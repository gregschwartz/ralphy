/**
 * Telegram bot command
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { TelegramBot } from "../../telegram/index.ts";
import type { TelegramConfig } from "../../telegram/types.ts";
import { logInfo, logError, logWarn } from "../../ui/logger.ts";

const CONFIG_DIR = join(process.env.HOME || "~", ".ralphy");
const TELEGRAM_CONFIG_FILE = join(CONFIG_DIR, "telegram.yaml");
const DEFAULT_CODE_DIR = join(process.env.HOME || "~", "code");

interface TelegramConfigFile {
	bot_token: string;
	allowed_chat_ids?: number[];
	code_dir?: string;
	github_username?: string;
}

/**
 * Load telegram configuration
 */
function loadTelegramConfig(): TelegramConfigFile | null {
	if (!existsSync(TELEGRAM_CONFIG_FILE)) {
		return null;
	}

	try {
		const content = readFileSync(TELEGRAM_CONFIG_FILE, "utf-8");
		return YAML.parse(content) as TelegramConfigFile;
	} catch (error) {
		logError(`Failed to read telegram config: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}

/**
 * Save telegram configuration
 */
function saveTelegramConfig(config: TelegramConfigFile): void {
	if (!existsSync(CONFIG_DIR)) {
		mkdirSync(CONFIG_DIR, { recursive: true });
	}

	const content = YAML.stringify(config);
	writeFileSync(TELEGRAM_CONFIG_FILE, content, "utf-8");
}

/**
 * Initialize telegram configuration interactively
 */
export async function initTelegram(): Promise<void> {
	logInfo("Telegram Bot Setup");
	logInfo("==================\n");

	logInfo("To create a Telegram bot:");
	logInfo("1. Open Telegram and search for @BotFather");
	logInfo("2. Send /newbot and follow the prompts");
	logInfo("3. Copy the API token provided\n");

	// Check if we have stdin
	const readline = await import("node:readline");
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});

	const question = (prompt: string): Promise<string> => {
		return new Promise((resolve) => {
			rl.question(prompt, (answer) => {
				resolve(answer);
			});
		});
	};

	try {
		const existingConfig = loadTelegramConfig();

		// Bot token
		const tokenPrompt = existingConfig?.bot_token
			? `Bot token [${existingConfig.bot_token.slice(0, 10)}...]: `
			: "Bot token: ";
		const token = (await question(tokenPrompt)) || existingConfig?.bot_token || "";

		if (!token) {
			logError("Bot token is required");
			rl.close();
			return;
		}

		// Code directory
		const codeDirPrompt = `Code directory [${existingConfig?.code_dir || DEFAULT_CODE_DIR}]: `;
		const codeDir = (await question(codeDirPrompt)) || existingConfig?.code_dir || DEFAULT_CODE_DIR;

		// Allowed chat IDs
		const chatIdsPrompt = existingConfig?.allowed_chat_ids?.length
			? `Allowed chat IDs (comma-separated, empty = all) [${existingConfig.allowed_chat_ids.join(",")}]: `
			: "Allowed chat IDs (comma-separated, empty = all): ";
		const chatIdsInput = await question(chatIdsPrompt);

		let allowedChatIds: number[] = existingConfig?.allowed_chat_ids || [];
		if (chatIdsInput.trim()) {
			allowedChatIds = chatIdsInput
				.split(",")
				.map((id) => Number.parseInt(id.trim(), 10))
				.filter((id) => !Number.isNaN(id));
		}

		// GitHub username (optional)
		const githubPrompt = existingConfig?.github_username
			? `GitHub username (optional) [${existingConfig.github_username}]: `
			: "GitHub username (optional): ";
		const githubUsername = (await question(githubPrompt)) || existingConfig?.github_username || "";

		rl.close();

		// Save config
		const config: TelegramConfigFile = {
			bot_token: token,
			code_dir: codeDir,
			...(allowedChatIds.length > 0 && { allowed_chat_ids: allowedChatIds }),
			...(githubUsername && { github_username: githubUsername }),
		};

		saveTelegramConfig(config);

		logInfo("\nConfiguration saved to ~/.ralphy/telegram.yaml");
		logInfo("\nTo start the bot, run:");
		logInfo("  ralphy --telegram\n");

		logInfo("To find your chat ID:");
		logInfo("1. Start the bot with --telegram");
		logInfo("2. Send a message to your bot");
		logInfo("3. Check the bot logs for your chat ID");
	} catch (error) {
		rl.close();
		throw error;
	}
}

/**
 * Run the telegram bot
 */
export async function runTelegram(tokenOverride?: string): Promise<void> {
	// Try to load config
	let config = loadTelegramConfig();

	// Allow token override via argument or environment
	const token = tokenOverride || process.env.TELEGRAM_BOT_TOKEN || config?.bot_token;

	if (!token) {
		logError("Telegram bot token not configured.");
		logInfo("\nRun 'ralphy --telegram-init' to set up the bot, or");
		logInfo("Set TELEGRAM_BOT_TOKEN environment variable, or");
		logInfo("Pass token with --telegram-token <token>");
		process.exit(1);
	}

	const telegramConfig: TelegramConfig = {
		botToken: token,
		codeDir: config?.code_dir || DEFAULT_CODE_DIR,
		allowedChatIds: config?.allowed_chat_ids,
		githubUsername: config?.github_username,
	};

	// Verify code directory exists
	if (!existsSync(telegramConfig.codeDir)) {
		logWarn(`Code directory ${telegramConfig.codeDir} does not exist. Creating it.`);
		mkdirSync(telegramConfig.codeDir, { recursive: true });
	}

	// Create and start bot
	const bot = new TelegramBot(telegramConfig);

	// Handle shutdown
	const shutdown = () => {
		logInfo("\nShutting down...");
		bot.stop();
		process.exit(0);
	};

	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);

	try {
		await bot.start();

		logInfo("\nBot is running. Press Ctrl+C to stop.");
		logInfo(`Monitoring projects in: ${telegramConfig.codeDir}`);

		if (telegramConfig.allowedChatIds?.length) {
			logInfo(`Allowed chat IDs: ${telegramConfig.allowedChatIds.join(", ")}`);
		} else {
			logWarn("No chat ID restrictions. Anyone can use this bot.");
		}

		// Keep the process running
		await new Promise(() => {});
	} catch (error) {
		logError(`Bot error: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
}
