/**
 * Telegram Bot API Client
 */

import type {
	TelegramUpdate,
	TelegramSendMessageParams,
	TelegramEditMessageParams,
	TelegramInlineKeyboardMarkup,
} from "./types.ts";

const TELEGRAM_API_BASE = "https://api.telegram.org/bot";

export class TelegramAPI {
	private token: string;
	private baseUrl: string;

	constructor(token: string) {
		this.token = token;
		this.baseUrl = `${TELEGRAM_API_BASE}${token}`;
	}

	/**
	 * Make a request to the Telegram API
	 */
	private async request<T>(method: string, params?: Record<string, unknown>): Promise<T> {
		const url = `${this.baseUrl}/${method}`;
		const response = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: params ? JSON.stringify(params) : undefined,
		});

		const data = await response.json();

		if (!data.ok) {
			throw new Error(`Telegram API error: ${data.description || "Unknown error"}`);
		}

		return data.result as T;
	}

	/**
	 * Get bot info to verify token
	 */
	async getMe(): Promise<{ id: number; username: string; first_name: string }> {
		return this.request("getMe");
	}

	/**
	 * Get updates using long polling
	 */
	async getUpdates(offset?: number, timeout = 30): Promise<TelegramUpdate[]> {
		return this.request("getUpdates", {
			offset,
			timeout,
			allowed_updates: ["message", "callback_query"],
		});
	}

	/**
	 * Send a message
	 */
	async sendMessage(params: TelegramSendMessageParams): Promise<{ message_id: number }> {
		return this.request("sendMessage", params);
	}

	/**
	 * Edit a message
	 */
	async editMessageText(params: TelegramEditMessageParams): Promise<boolean> {
		return this.request("editMessageText", params);
	}

	/**
	 * Answer a callback query (required to remove loading state)
	 */
	async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean> {
		return this.request("answerCallbackQuery", {
			callback_query_id: callbackQueryId,
			text,
		});
	}

	/**
	 * Delete a message
	 */
	async deleteMessage(chatId: number, messageId: number): Promise<boolean> {
		return this.request("deleteMessage", {
			chat_id: chatId,
			message_id: messageId,
		});
	}

	/**
	 * Send a message with inline keyboard for priority selection
	 */
	async sendPrioritySelection(chatId: number, taskDescription: string, replyToMessageId?: number): Promise<{ message_id: number }> {
		const keyboard: TelegramInlineKeyboardMarkup = {
			inline_keyboard: [
				[
					{ text: "🔴 High", callback_data: "priority:high" },
					{ text: "🟡 Medium", callback_data: "priority:medium" },
					{ text: "🟢 Low", callback_data: "priority:low" },
				],
			],
		};

		return this.sendMessage({
			chat_id: chatId,
			text: `📋 *New Task*\n\n${escapeMarkdown(taskDescription)}\n\nSelect priority:`,
			parse_mode: "MarkdownV2",
			reply_markup: keyboard,
			reply_to_message_id: replyToMessageId,
		});
	}

	/**
	 * Send project selection keyboard
	 */
	async sendProjectSelection(
		chatId: number,
		messageId: number,
		projects: { name: string; callbackData: string }[],
		page = 0,
		pageSize = 8,
	): Promise<boolean> {
		const start = page * pageSize;
		const pageProjects = projects.slice(start, start + pageSize);
		const totalPages = Math.ceil(projects.length / pageSize);

		const keyboard: TelegramInlineKeyboardMarkup = {
			inline_keyboard: [
				// Project buttons (2 per row)
				...chunk(
					pageProjects.map((p) => ({
						text: p.name,
						callback_data: p.callbackData,
					})),
					2,
				),
				// Navigation row
				...(totalPages > 1
					? [
							[
								...(page > 0 ? [{ text: "⬅️ Prev", callback_data: `page:${page - 1}` }] : []),
								{ text: `${page + 1}/${totalPages}`, callback_data: "noop" },
								...(page < totalPages - 1 ? [{ text: "Next ➡️", callback_data: `page:${page + 1}` }] : []),
							],
						]
					: []),
				// Special options
				[
					{ text: "🔍 Search GitHub", callback_data: "github:search" },
					{ text: "➕ Create New", callback_data: "project:new" },
				],
				[{ text: "❌ Cancel", callback_data: "cancel" }],
			],
		};

		return this.editMessageText({
			chat_id: chatId,
			message_id: messageId,
			text: "Select a project:",
			reply_markup: keyboard,
		});
	}

	/**
	 * Send GitHub search prompt
	 */
	async sendGitHubSearchPrompt(chatId: number, messageId: number): Promise<boolean> {
		const keyboard: TelegramInlineKeyboardMarkup = {
			inline_keyboard: [
				[{ text: "📦 My Repos", callback_data: "github:my" }],
				[{ text: "⬅️ Back", callback_data: "back:projects" }],
			],
		};

		return this.editMessageText({
			chat_id: chatId,
			message_id: messageId,
			text: "🔍 *GitHub Repository*\n\nReply with a GitHub repo URL or `owner/repo` format\\.\n\nOr select from your repos:",
			parse_mode: "MarkdownV2",
			reply_markup: keyboard,
		});
	}

	/**
	 * Send new project creation prompt
	 */
	async sendNewProjectPrompt(chatId: number, messageId: number): Promise<boolean> {
		const keyboard: TelegramInlineKeyboardMarkup = {
			inline_keyboard: [[{ text: "⬅️ Back", callback_data: "back:projects" }]],
		};

		return this.editMessageText({
			chat_id: chatId,
			message_id: messageId,
			text: "➕ *Create New Repository*\n\nReply with the name for your new repository:",
			parse_mode: "MarkdownV2",
			reply_markup: keyboard,
		});
	}

	/**
	 * Send processing status
	 */
	async sendProcessingStatus(chatId: number, messageId: number, status: string): Promise<boolean> {
		return this.editMessageText({
			chat_id: chatId,
			message_id: messageId,
			text: `⏳ ${status}`,
		});
	}

	/**
	 * Send task created confirmation
	 */
	async sendTaskCreated(
		chatId: number,
		taskTitle: string,
		projectName: string,
		priority: string,
		ralphyRunning: boolean,
	): Promise<{ message_id: number }> {
		const priorityEmoji = priority === "high" ? "🔴" : priority === "medium" ? "🟡" : "🟢";
		const ralphyStatus = ralphyRunning ? "🤖 Ralphy is working on it\\!" : "🤖 Ralphy launched\\!";

		return this.sendMessage({
			chat_id: chatId,
			text: `✅ *Task Created*\n\n*Title:* ${escapeMarkdown(taskTitle)}\n*Project:* ${escapeMarkdown(projectName)}\n*Priority:* ${priorityEmoji} ${priority}\n\n${ralphyStatus}`,
			parse_mode: "MarkdownV2",
		});
	}

	/**
	 * Send error message
	 */
	async sendError(chatId: number, error: string): Promise<{ message_id: number }> {
		return this.sendMessage({
			chat_id: chatId,
			text: `❌ *Error*\n\n${escapeMarkdown(error)}`,
			parse_mode: "MarkdownV2",
		});
	}
}

/**
 * Escape special characters for MarkdownV2
 */
function escapeMarkdown(text: string): string {
	return text.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

/**
 * Split array into chunks
 */
function chunk<T>(arr: T[], size: number): T[][] {
	const result: T[][] = [];
	for (let i = 0; i < arr.length; i += size) {
		result.push(arr.slice(i, i + size));
	}
	return result;
}
