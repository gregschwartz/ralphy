/**
 * Project management for Telegram bot
 * Handles local projects, GitHub cloning/forking, and new repo creation
 */

import { existsSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";
import { spawn, execSync } from "node:child_process";
import type { ProjectInfo } from "./types.ts";

/**
 * Get local projects from a directory
 */
export function getLocalProjects(codeDir: string): ProjectInfo[] {
	if (!existsSync(codeDir)) {
		return [];
	}

	const entries = readdirSync(codeDir);
	const projects: ProjectInfo[] = [];

	for (const entry of entries) {
		const fullPath = join(codeDir, entry);
		try {
			const stat = statSync(fullPath);
			if (stat.isDirectory()) {
				// Check if it looks like a project (has .git, package.json, etc.)
				const isProject =
					existsSync(join(fullPath, ".git")) ||
					existsSync(join(fullPath, "package.json")) ||
					existsSync(join(fullPath, "Cargo.toml")) ||
					existsSync(join(fullPath, "go.mod")) ||
					existsSync(join(fullPath, "pyproject.toml")) ||
					existsSync(join(fullPath, "requirements.txt")) ||
					existsSync(join(fullPath, "pom.xml")) ||
					existsSync(join(fullPath, "build.gradle"));

				if (isProject) {
					// Try to get GitHub remote if it's a git repo
					let githubRepo: string | undefined;
					if (existsSync(join(fullPath, ".git"))) {
						try {
							const remote = execSync("git remote get-url origin", {
								cwd: fullPath,
								encoding: "utf-8",
								stdio: ["pipe", "pipe", "pipe"],
							}).trim();
							const match = remote.match(/github\.com[:/]([^/]+\/[^/.]+)/);
							if (match) {
								githubRepo = match[1].replace(/\.git$/, "");
							}
						} catch {
							// Ignore errors
						}
					}

					projects.push({
						name: entry,
						path: fullPath,
						source: "local",
						githubRepo,
					});
				}
			}
		} catch {
			// Skip entries we can't stat
		}
	}

	// Sort by modification time (most recent first)
	projects.sort((a, b) => {
		try {
			const aTime = statSync(a.path).mtime.getTime();
			const bTime = statSync(b.path).mtime.getTime();
			return bTime - aTime;
		} catch {
			return 0;
		}
	});

	return projects;
}

/**
 * Get user's GitHub repositories using gh CLI
 */
export async function getGitHubUserRepos(limit = 30): Promise<{ name: string; fullName: string; description: string }[]> {
	return new Promise((resolve) => {
		const proc = spawn("gh", ["repo", "list", "--json", "name,nameWithOwner,description", "--limit", String(limit)], {
			stdio: ["pipe", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";

		proc.stdout.on("data", (data) => {
			stdout += data.toString();
		});

		proc.stderr.on("data", (data) => {
			stderr += data.toString();
		});

		proc.on("close", (code) => {
			if (code !== 0) {
				console.error("gh repo list failed:", stderr);
				resolve([]);
				return;
			}

			try {
				const repos = JSON.parse(stdout);
				resolve(
					repos.map((r: { name: string; nameWithOwner: string; description: string }) => ({
						name: r.name,
						fullName: r.nameWithOwner,
						description: r.description || "",
					})),
				);
			} catch {
				resolve([]);
			}
		});
	});
}

/**
 * Clone a GitHub repository
 */
export async function cloneGitHubRepo(
	repoSpec: string,
	codeDir: string,
	fork = false,
): Promise<{ success: boolean; path?: string; error?: string }> {
	// Normalize repo spec (could be URL or owner/repo)
	let owner: string;
	let repo: string;

	if (repoSpec.includes("github.com")) {
		const match = repoSpec.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
		if (!match) {
			return { success: false, error: "Invalid GitHub URL" };
		}
		owner = match[1];
		repo = match[2].replace(/\.git$/, "");
	} else if (repoSpec.includes("/")) {
		[owner, repo] = repoSpec.split("/");
	} else {
		return { success: false, error: "Invalid repo format. Use owner/repo or GitHub URL" };
	}

	const targetPath = join(codeDir, repo);

	// Check if already exists
	if (existsSync(targetPath)) {
		return { success: true, path: targetPath };
	}

	// Ensure code directory exists
	if (!existsSync(codeDir)) {
		mkdirSync(codeDir, { recursive: true });
	}

	return new Promise((resolve) => {
		const args = fork
			? ["repo", "fork", `${owner}/${repo}`, "--clone", "--", targetPath]
			: ["repo", "clone", `${owner}/${repo}`, targetPath];

		const proc = spawn("gh", args, {
			stdio: ["pipe", "pipe", "pipe"],
			cwd: codeDir,
		});

		let stderr = "";

		proc.stderr.on("data", (data) => {
			stderr += data.toString();
		});

		proc.on("close", (code) => {
			if (code !== 0) {
				resolve({ success: false, error: stderr || "Clone failed" });
			} else {
				resolve({ success: true, path: targetPath });
			}
		});
	});
}

/**
 * Create a new GitHub repository
 */
export async function createGitHubRepo(
	name: string,
	codeDir: string,
	description?: string,
): Promise<{ success: boolean; path?: string; error?: string }> {
	const targetPath = join(codeDir, name);

	// Check if already exists
	if (existsSync(targetPath)) {
		return { success: false, error: `Directory ${name} already exists` };
	}

	// Ensure code directory exists
	if (!existsSync(codeDir)) {
		mkdirSync(codeDir, { recursive: true });
	}

	return new Promise((resolve) => {
		const args = ["repo", "create", name, "--private", "--clone"];
		if (description) {
			args.push("--description", description);
		}

		const proc = spawn("gh", args, {
			stdio: ["pipe", "pipe", "pipe"],
			cwd: codeDir,
		});

		let stderr = "";

		proc.stderr.on("data", (data) => {
			stderr += data.toString();
		});

		proc.on("close", (code) => {
			if (code !== 0) {
				resolve({ success: false, error: stderr || "Repository creation failed" });
			} else {
				resolve({ success: true, path: targetPath });
			}
		});
	});
}

/**
 * Check if a GitHub repo is owned by the user (for fork decision)
 */
export async function isOwnRepo(repoSpec: string): Promise<boolean> {
	return new Promise((resolve) => {
		// Get current user
		const proc = spawn("gh", ["api", "user", "-q", ".login"], {
			stdio: ["pipe", "pipe", "pipe"],
		});

		let stdout = "";

		proc.stdout.on("data", (data) => {
			stdout += data.toString();
		});

		proc.on("close", (code) => {
			if (code !== 0) {
				resolve(false);
				return;
			}

			const username = stdout.trim();
			const [owner] = repoSpec.includes("/") ? repoSpec.split("/") : [repoSpec];
			resolve(owner.toLowerCase() === username.toLowerCase());
		});
	});
}

/**
 * Ensure tasks directory exists in a project
 */
export function ensureTasksDir(projectPath: string): string {
	const tasksDir = join(projectPath, "tasks");
	if (!existsSync(tasksDir)) {
		mkdirSync(tasksDir, { recursive: true });
	}
	return tasksDir;
}

/**
 * Get unique task filename
 */
export function getTaskFilename(tasksDir: string, priority: string): string {
	const date = new Date();
	const dateStr = date.toISOString().split("T")[0];
	const timeStr = date.toTimeString().split(" ")[0].replace(/:/g, "-");

	let filename = `${dateStr}-${priority}-task.yaml`;
	let counter = 1;

	while (existsSync(join(tasksDir, filename))) {
		filename = `${dateStr}-${priority}-task-${counter}.yaml`;
		counter++;
	}

	return filename;
}
