/**
 * Telegram Bot Types
 */

export type Priority = "high" | "medium" | "low";

export interface PendingTask {
	/** Chat ID where task was submitted */
	chatId: number;
	/** Message ID of the original task message */
	messageId: number;
	/** The task description from user */
	description: string;
	/** Selected priority */
	priority?: Priority;
	/** Selected project path */
	projectPath?: string;
	/** Timestamp when task was created */
	createdAt: Date;
}

export interface ProjectInfo {
	/** Display name */
	name: string;
	/** Full path to project */
	path: string;
	/** Source: local, github, or new */
	source: "local" | "github" | "new";
	/** GitHub repo if applicable (owner/repo) */
	githubRepo?: string;
}

export interface TelegramConfig {
	/** Telegram Bot API token */
	botToken: string;
	/** Allowed chat IDs (empty = allow all) */
	allowedChatIds?: number[];
	/** Path to code directory */
	codeDir: string;
	/** GitHub username for repo operations */
	githubUsername?: string;
}

export interface RunningRalphy {
	/** Project path */
	projectPath: string;
	/** Process ID */
	pid: number;
	/** Start time */
	startedAt: Date;
}

/**
 * Telegram API types (subset needed for our bot)
 */
export interface TelegramUpdate {
	update_id: number;
	message?: TelegramMessage;
	callback_query?: TelegramCallbackQuery;
}

export interface TelegramMessage {
	message_id: number;
	from?: TelegramUser;
	chat: TelegramChat;
	date: number;
	text?: string;
	reply_to_message?: TelegramMessage;
}

export interface TelegramCallbackQuery {
	id: string;
	from: TelegramUser;
	message?: TelegramMessage;
	chat_instance: string;
	data?: string;
}

export interface TelegramUser {
	id: number;
	is_bot: boolean;
	first_name: string;
	last_name?: string;
	username?: string;
}

export interface TelegramChat {
	id: number;
	type: "private" | "group" | "supergroup" | "channel";
	title?: string;
	username?: string;
	first_name?: string;
	last_name?: string;
}

export interface TelegramInlineKeyboardButton {
	text: string;
	callback_data?: string;
	url?: string;
}

export interface TelegramInlineKeyboardMarkup {
	inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramSendMessageParams {
	chat_id: number;
	text: string;
	parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
	reply_markup?: TelegramInlineKeyboardMarkup;
	reply_to_message_id?: number;
}

export interface TelegramEditMessageParams {
	chat_id: number;
	message_id: number;
	text: string;
	parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
	reply_markup?: TelegramInlineKeyboardMarkup;
}
