/**
 * Telegram Bot Service
 * Main bot logic that handles the conversation flow
 */

import { join } from "node:path";
import { TelegramAPI } from "./api.ts";
import type {
	TelegramConfig,
	TelegramUpdate,
	TelegramMessage,
	TelegramCallbackQuery,
	PendingTask,
	Priority,
	ProjectInfo,
} from "./types.ts";
import {
	getLocalProjects,
	getGitHubUserRepos,
	cloneGitHubRepo,
	createGitHubRepo,
	isOwnRepo,
} from "./projects.ts";
import { generateTaskTemplate, saveTaskTemplate } from "./task-template.ts";
import { launchRalphy, isRalphyRunning, getRalphyStatus, getAllRunningInstances } from "./ralphy-launcher.ts";
import { logInfo, logError, logDebug } from "../ui/logger.ts";

// Conversation state management
const pendingTasks = new Map<number, PendingTask>(); // chatId -> task
const awaitingInput = new Map<number, "github_repo" | "new_repo_name">(); // chatId -> input type
const projectPages = new Map<number, number>(); // chatId -> current page

export class TelegramBot {
	private api: TelegramAPI;
	private config: TelegramConfig;
	private running = false;
	private lastUpdateId = 0;
	private projects: ProjectInfo[] = [];

	constructor(config: TelegramConfig) {
		this.config = config;
		this.api = new TelegramAPI(config.botToken);
	}

	/**
	 * Start the bot
	 */
	async start(): Promise<void> {
		// Verify token
		try {
			const me = await this.api.getMe();
			logInfo(`Telegram bot started as @${me.username}`);
		} catch (error) {
			logError(`Failed to start bot: ${error instanceof Error ? error.message : String(error)}`);
			throw error;
		}

		// Load projects
		this.refreshProjects();

		// Start polling
		this.running = true;
		this.poll();
	}

	/**
	 * Stop the bot
	 */
	stop(): void {
		this.running = false;
		logInfo("Telegram bot stopped");
	}

	/**
	 * Refresh local projects list
	 */
	private refreshProjects(): void {
		this.projects = getLocalProjects(this.config.codeDir);
		logDebug(`Found ${this.projects.length} local projects`);
	}

	/**
	 * Poll for updates
	 */
	private async poll(): Promise<void> {
		while (this.running) {
			try {
				const updates = await this.api.getUpdates(this.lastUpdateId + 1);

				for (const update of updates) {
					this.lastUpdateId = update.update_id;
					await this.handleUpdate(update);
				}
			} catch (error) {
				if (this.running) {
					logError(`Polling error: ${error instanceof Error ? error.message : String(error)}`);
					// Wait before retrying
					await new Promise((r) => setTimeout(r, 5000));
				}
			}
		}
	}

	/**
	 * Handle an incoming update
	 */
	private async handleUpdate(update: TelegramUpdate): Promise<void> {
		try {
			if (update.callback_query) {
				await this.handleCallbackQuery(update.callback_query);
			} else if (update.message) {
				await this.handleMessage(update.message);
			}
		} catch (error) {
			logError(`Error handling update: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Check if chat is authorized
	 */
	private isAuthorized(chatId: number): boolean {
		if (!this.config.allowedChatIds || this.config.allowedChatIds.length === 0) {
			return true;
		}
		return this.config.allowedChatIds.includes(chatId);
	}

	/**
	 * Handle incoming message
	 */
	private async handleMessage(message: TelegramMessage): Promise<void> {
		const chatId = message.chat.id;

		if (!this.isAuthorized(chatId)) {
			await this.api.sendMessage({
				chat_id: chatId,
				text: "Unauthorized. Your chat ID is not in the allowed list.",
			});
			return;
		}

		const text = message.text?.trim();
		if (!text) return;

		// Handle commands
		if (text.startsWith("/")) {
			await this.handleCommand(chatId, text);
			return;
		}

		// Handle awaited input
		const awaitedType = awaitingInput.get(chatId);
		if (awaitedType) {
			await this.handleAwaitedInput(chatId, text, awaitedType, message.message_id);
			return;
		}

		// Check if it's a reply to a bot message with pending task
		const pending = pendingTasks.get(chatId);
		if (pending && message.reply_to_message) {
			// User might be providing additional context - append to description
			pending.description += `\n\n${text}`;
			return;
		}

		// New task submission
		await this.startNewTask(chatId, text, message.message_id);
	}

	/**
	 * Handle command
	 */
	private async handleCommand(chatId: number, command: string): Promise<void> {
		const [cmd, ...args] = command.split(" ");

		switch (cmd.toLowerCase()) {
			case "/start":
			case "/help":
				await this.api.sendMessage({
					chat_id: chatId,
					text: `*Ralphy Task Bot*\n\nSend me a task description and I'll help you create it\\.\n\n*Commands:*\n/status \\- Show running Ralphy instances\n/projects \\- List available projects\n/refresh \\- Refresh projects list\n/cancel \\- Cancel current task creation`,
					parse_mode: "MarkdownV2",
				});
				break;

			case "/status":
				await this.showStatus(chatId);
				break;

			case "/projects":
				await this.showProjects(chatId);
				break;

			case "/refresh":
				this.refreshProjects();
				await this.api.sendMessage({
					chat_id: chatId,
					text: `Refreshed. Found ${this.projects.length} projects in ${this.config.codeDir}`,
				});
				break;

			case "/cancel":
				pendingTasks.delete(chatId);
				awaitingInput.delete(chatId);
				await this.api.sendMessage({
					chat_id: chatId,
					text: "Task creation cancelled.",
				});
				break;

			default:
				await this.api.sendMessage({
					chat_id: chatId,
					text: "Unknown command. Use /help for available commands.",
				});
		}
	}

	/**
	 * Show running instances status
	 */
	private async showStatus(chatId: number): Promise<void> {
		const instances = getAllRunningInstances();

		if (instances.length === 0) {
			await this.api.sendMessage({
				chat_id: chatId,
				text: "No Ralphy instances currently running.",
			});
			return;
		}

		let text = "*Running Ralphy Instances:*\n\n";
		for (const instance of instances) {
			const status = await getRalphyStatus(instance.projectPath);
			const projectName = instance.projectPath.split("/").pop() || instance.projectPath;
			text += `\\- *${escapeMarkdown(projectName)}*\n  PID: ${instance.pid} \\| Uptime: ${status.uptime || "unknown"}\n\n`;
		}

		await this.api.sendMessage({
			chat_id: chatId,
			text,
			parse_mode: "MarkdownV2",
		});
	}

	/**
	 * Show available projects
	 */
	private async showProjects(chatId: number): Promise<void> {
		if (this.projects.length === 0) {
			await this.api.sendMessage({
				chat_id: chatId,
				text: `No projects found in ${this.config.codeDir}`,
			});
			return;
		}

		let text = `*Projects in ${escapeMarkdown(this.config.codeDir)}:*\n\n`;
		for (const project of this.projects.slice(0, 20)) {
			text += `\\- ${escapeMarkdown(project.name)}`;
			if (project.githubRepo) {
				text += ` \\(${escapeMarkdown(project.githubRepo)}\\)`;
			}
			text += "\n";
		}

		if (this.projects.length > 20) {
			text += `\n_\\.\\.\\. and ${this.projects.length - 20} more_`;
		}

		await this.api.sendMessage({
			chat_id: chatId,
			text,
			parse_mode: "MarkdownV2",
		});
	}

	/**
	 * Start new task creation flow
	 */
	private async startNewTask(chatId: number, description: string, messageId: number): Promise<void> {
		// Store pending task
		const task: PendingTask = {
			chatId,
			messageId,
			description,
			createdAt: new Date(),
		};
		pendingTasks.set(chatId, task);

		// Send priority selection
		await this.api.sendPrioritySelection(chatId, description, messageId);
	}

	/**
	 * Handle callback query (button press)
	 */
	private async handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
		const chatId = query.message?.chat.id;
		const messageId = query.message?.message_id;
		const data = query.data;

		if (!chatId || !messageId || !data) {
			await this.api.answerCallbackQuery(query.id);
			return;
		}

		if (!this.isAuthorized(chatId)) {
			await this.api.answerCallbackQuery(query.id, "Unauthorized");
			return;
		}

		// Acknowledge the callback
		await this.api.answerCallbackQuery(query.id);

		// Parse callback data
		const [action, value] = data.split(":");

		switch (action) {
			case "priority":
				await this.handlePrioritySelection(chatId, messageId, value as Priority);
				break;

			case "project":
				if (value === "new") {
					await this.api.sendNewProjectPrompt(chatId, messageId);
					awaitingInput.set(chatId, "new_repo_name");
				} else {
					await this.handleProjectSelection(chatId, messageId, value);
				}
				break;

			case "github":
				if (value === "search") {
					await this.api.sendGitHubSearchPrompt(chatId, messageId);
					awaitingInput.set(chatId, "github_repo");
				} else if (value === "my") {
					await this.showGitHubRepos(chatId, messageId);
				}
				break;

			case "ghrepo":
				await this.handleGitHubRepoSelection(chatId, messageId, value);
				break;

			case "page":
				await this.handlePageChange(chatId, messageId, Number.parseInt(value, 10));
				break;

			case "back":
				if (value === "projects") {
					awaitingInput.delete(chatId);
					await this.showProjectSelection(chatId, messageId);
				}
				break;

			case "cancel":
				pendingTasks.delete(chatId);
				awaitingInput.delete(chatId);
				projectPages.delete(chatId);
				await this.api.editMessageText({
					chat_id: chatId,
					message_id: messageId,
					text: "Task creation cancelled.",
				});
				break;

			case "noop":
				// Do nothing (used for page indicator)
				break;
		}
	}

	/**
	 * Handle priority selection
	 */
	private async handlePrioritySelection(chatId: number, messageId: number, priority: Priority): Promise<void> {
		const task = pendingTasks.get(chatId);
		if (!task) {
			await this.api.editMessageText({
				chat_id: chatId,
				message_id: messageId,
				text: "Session expired. Please start a new task.",
			});
			return;
		}

		task.priority = priority;
		projectPages.set(chatId, 0);

		// Show project selection
		await this.showProjectSelection(chatId, messageId);
	}

	/**
	 * Show project selection keyboard
	 */
	private async showProjectSelection(chatId: number, messageId: number): Promise<void> {
		const page = projectPages.get(chatId) || 0;

		const projectButtons = this.projects.map((p) => ({
			name: p.name,
			callbackData: `project:${p.path}`,
		}));

		await this.api.sendProjectSelection(chatId, messageId, projectButtons, page);
	}

	/**
	 * Handle project selection
	 */
	private async handleProjectSelection(chatId: number, messageId: number, projectPath: string): Promise<void> {
		const task = pendingTasks.get(chatId);
		if (!task) {
			await this.api.editMessageText({
				chat_id: chatId,
				message_id: messageId,
				text: "Session expired. Please start a new task.",
			});
			return;
		}

		task.projectPath = projectPath;

		// Process the task
		await this.processTask(chatId, messageId, task);
	}

	/**
	 * Show user's GitHub repos
	 */
	private async showGitHubRepos(chatId: number, messageId: number): Promise<void> {
		await this.api.sendProcessingStatus(chatId, messageId, "Fetching your GitHub repos...");

		const repos = await getGitHubUserRepos();

		if (repos.length === 0) {
			await this.api.editMessageText({
				chat_id: chatId,
				message_id: messageId,
				text: "No repos found or gh CLI not authenticated. Please run `gh auth login` first.",
			});
			return;
		}

		const projectButtons = repos.map((r) => ({
			name: r.name,
			callbackData: `ghrepo:${r.fullName}`,
		}));

		await this.api.sendProjectSelection(chatId, messageId, projectButtons);
	}

	/**
	 * Handle GitHub repo selection
	 */
	private async handleGitHubRepoSelection(chatId: number, messageId: number, repoFullName: string): Promise<void> {
		const task = pendingTasks.get(chatId);
		if (!task) {
			await this.api.editMessageText({
				chat_id: chatId,
				message_id: messageId,
				text: "Session expired. Please start a new task.",
			});
			return;
		}

		await this.api.sendProcessingStatus(chatId, messageId, "Cloning repository...");

		const result = await cloneGitHubRepo(repoFullName, this.config.codeDir);

		if (!result.success) {
			await this.api.sendError(chatId, result.error || "Failed to clone repository");
			return;
		}

		task.projectPath = result.path;
		this.refreshProjects();

		await this.processTask(chatId, messageId, task);
	}

	/**
	 * Handle awaited text input
	 */
	private async handleAwaitedInput(
		chatId: number,
		text: string,
		inputType: "github_repo" | "new_repo_name",
		messageId: number,
	): Promise<void> {
		const task = pendingTasks.get(chatId);
		if (!task) {
			awaitingInput.delete(chatId);
			await this.api.sendMessage({
				chat_id: chatId,
				text: "Session expired. Please start a new task.",
			});
			return;
		}

		awaitingInput.delete(chatId);

		if (inputType === "github_repo") {
			// Clone/fork the repository
			const statusMsg = await this.api.sendMessage({
				chat_id: chatId,
				text: "Processing repository...",
			});

			// Determine if we should fork
			const isOwn = await isOwnRepo(text);
			const result = await cloneGitHubRepo(text, this.config.codeDir, !isOwn);

			if (!result.success) {
				await this.api.editMessageText({
					chat_id: chatId,
					message_id: statusMsg.message_id,
					text: `Failed: ${result.error}`,
				});
				return;
			}

			task.projectPath = result.path;
			this.refreshProjects();

			await this.processTask(chatId, statusMsg.message_id, task);
		} else if (inputType === "new_repo_name") {
			// Create new repository
			const statusMsg = await this.api.sendMessage({
				chat_id: chatId,
				text: "Creating repository...",
			});

			const result = await createGitHubRepo(text, this.config.codeDir, task.description.slice(0, 100));

			if (!result.success) {
				await this.api.editMessageText({
					chat_id: chatId,
					message_id: statusMsg.message_id,
					text: `Failed: ${result.error}`,
				});
				return;
			}

			task.projectPath = result.path;
			this.refreshProjects();

			await this.processTask(chatId, statusMsg.message_id, task);
		}
	}

	/**
	 * Handle page change
	 */
	private async handlePageChange(chatId: number, messageId: number, page: number): Promise<void> {
		projectPages.set(chatId, page);
		await this.showProjectSelection(chatId, messageId);
	}

	/**
	 * Process the complete task
	 */
	private async processTask(chatId: number, messageId: number, task: PendingTask): Promise<void> {
		if (!task.priority || !task.projectPath) {
			await this.api.editMessageText({
				chat_id: chatId,
				message_id: messageId,
				text: "Missing task information. Please start over.",
			});
			return;
		}

		await this.api.sendProcessingStatus(chatId, messageId, "Generating task template with Claude...");

		// Generate task template
		const templateResult = await generateTaskTemplate(task.description, task.priority, task.projectPath);

		if (!templateResult.success || !templateResult.template) {
			await this.api.sendError(chatId, templateResult.error || "Failed to generate task template");
			return;
		}

		// Save task
		const taskFile = saveTaskTemplate(templateResult.template, task.projectPath);

		await this.api.sendProcessingStatus(chatId, messageId, "Launching Ralphy...");

		// Launch ralphy
		const alreadyRunning = isRalphyRunning(task.projectPath);
		let ralphyLaunched = false;

		if (!alreadyRunning) {
			const launchResult = await launchRalphy(task.projectPath, taskFile, {
				engine: "claude",
			});
			ralphyLaunched = launchResult.success;

			if (!launchResult.success) {
				logError(`Failed to launch Ralphy: ${launchResult.error}`);
			}
		}

		// Clean up
		pendingTasks.delete(chatId);
		projectPages.delete(chatId);

		// Send confirmation
		const projectName = task.projectPath.split("/").pop() || task.projectPath;
		await this.api.sendTaskCreated(
			chatId,
			templateResult.template.title,
			projectName,
			task.priority,
			alreadyRunning || ralphyLaunched,
		);
	}
}

/**
 * Escape special characters for MarkdownV2
 */
function escapeMarkdown(text: string): string {
	return text.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}
