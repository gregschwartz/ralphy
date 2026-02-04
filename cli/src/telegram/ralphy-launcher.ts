/**
 * Ralphy process launcher and tracker
 */

import { spawn, execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import type { RunningRalphy } from "./types.ts";

// In-memory tracking of running instances
const runningInstances = new Map<string, RunningRalphy>();

// File to persist running instances across restarts
const INSTANCES_FILE = join(process.env.HOME || "~", ".ralphy-telegram-instances.json");

/**
 * Load running instances from disk
 */
export function loadRunningInstances(): void {
	try {
		if (existsSync(INSTANCES_FILE)) {
			const data = JSON.parse(readFileSync(INSTANCES_FILE, "utf-8"));
			for (const instance of data) {
				// Verify process is still running
				if (isProcessRunning(instance.pid)) {
					runningInstances.set(instance.projectPath, {
						...instance,
						startedAt: new Date(instance.startedAt),
					});
				}
			}
		}
	} catch {
		// Ignore load errors
	}
}

/**
 * Save running instances to disk
 */
function saveRunningInstances(): void {
	try {
		const data = Array.from(runningInstances.values()).map((i) => ({
			...i,
			startedAt: i.startedAt.toISOString(),
		}));
		writeFileSync(INSTANCES_FILE, JSON.stringify(data, null, 2), "utf-8");
	} catch {
		// Ignore save errors
	}
}

/**
 * Check if a process is running
 */
function isProcessRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/**
 * Check if ralphy is already running for a project
 */
export function isRalphyRunning(projectPath: string): boolean {
	const instance = runningInstances.get(projectPath);
	if (!instance) {
		return false;
	}

	// Verify process is still running
	if (!isProcessRunning(instance.pid)) {
		runningInstances.delete(projectPath);
		saveRunningInstances();
		return false;
	}

	return true;
}

/**
 * Get running instance info
 */
export function getRunningInstance(projectPath: string): RunningRalphy | undefined {
	if (!isRalphyRunning(projectPath)) {
		return undefined;
	}
	return runningInstances.get(projectPath);
}

/**
 * Get all running instances
 */
export function getAllRunningInstances(): RunningRalphy[] {
	// Clean up dead instances
	for (const [path, instance] of runningInstances) {
		if (!isProcessRunning(instance.pid)) {
			runningInstances.delete(path);
		}
	}
	saveRunningInstances();

	return Array.from(runningInstances.values());
}

/**
 * Launch ralphy for a project
 */
export async function launchRalphy(
	projectPath: string,
	taskFile: string,
	options: {
		engine?: string;
		skipTests?: boolean;
		skipLint?: boolean;
	} = {},
): Promise<{ success: boolean; pid?: number; error?: string; alreadyRunning?: boolean }> {
	// Check if already running
	if (isRalphyRunning(projectPath)) {
		return { success: true, alreadyRunning: true, pid: runningInstances.get(projectPath)?.pid };
	}

	// Build ralphy command args
	const args: string[] = [];

	// Determine task source
	if (taskFile.endsWith(".yaml") || taskFile.endsWith(".yml")) {
		args.push("--yaml", taskFile);
	} else if (taskFile.endsWith(".json")) {
		args.push("--json", taskFile);
	} else {
		args.push("--prd", taskFile);
	}

	// Add options
	if (options.engine) {
		args.push(`--${options.engine}`);
	}
	if (options.skipTests) {
		args.push("--skip-tests");
	}
	if (options.skipLint) {
		args.push("--skip-lint");
	}

	return new Promise((resolve) => {
		// Try to find ralphy executable
		let ralphyCmd = "ralphy";
		try {
			execSync("which ralphy", { stdio: "pipe" });
		} catch {
			// If not in PATH, try common locations
			const possiblePaths = [
				join(process.env.HOME || "~", ".local", "bin", "ralphy"),
				join(process.env.HOME || "~", "bin", "ralphy"),
				"/usr/local/bin/ralphy",
				join(dirname(process.argv[1]), "ralphy"),
			];

			for (const p of possiblePaths) {
				if (existsSync(p)) {
					ralphyCmd = p;
					break;
				}
			}
		}

		// Spawn ralphy in detached mode
		const proc = spawn(ralphyCmd, args, {
			cwd: projectPath,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
		});

		// Handle errors
		proc.on("error", (error) => {
			resolve({ success: false, error: error.message });
		});

		// Give it a moment to start
		setTimeout(() => {
			if (proc.pid && isProcessRunning(proc.pid)) {
				// Track the instance
				const instance: RunningRalphy = {
					projectPath,
					pid: proc.pid,
					startedAt: new Date(),
				};
				runningInstances.set(projectPath, instance);
				saveRunningInstances();

				// Unref to allow this process to exit independently
				proc.unref();

				resolve({ success: true, pid: proc.pid });
			} else {
				resolve({ success: false, error: "Process failed to start" });
			}
		}, 1000);

		// Capture any early errors
		let stderr = "";
		proc.stderr?.on("data", (data) => {
			stderr += data.toString();
		});

		proc.on("close", (code) => {
			if (code !== 0 && code !== null) {
				runningInstances.delete(projectPath);
				saveRunningInstances();
			}
		});
	});
}

/**
 * Stop a running ralphy instance
 */
export function stopRalphy(projectPath: string): boolean {
	const instance = runningInstances.get(projectPath);
	if (!instance) {
		return false;
	}

	try {
		process.kill(instance.pid, "SIGTERM");
		runningInstances.delete(projectPath);
		saveRunningInstances();
		return true;
	} catch {
		runningInstances.delete(projectPath);
		saveRunningInstances();
		return false;
	}
}

/**
 * Get status of a ralphy instance
 */
export async function getRalphyStatus(
	projectPath: string,
): Promise<{ running: boolean; pid?: number; uptime?: string }> {
	const instance = runningInstances.get(projectPath);
	if (!instance) {
		return { running: false };
	}

	if (!isProcessRunning(instance.pid)) {
		runningInstances.delete(projectPath);
		saveRunningInstances();
		return { running: false };
	}

	const uptimeMs = Date.now() - instance.startedAt.getTime();
	const uptimeMinutes = Math.floor(uptimeMs / 60000);
	const uptimeHours = Math.floor(uptimeMinutes / 60);

	let uptime: string;
	if (uptimeHours > 0) {
		uptime = `${uptimeHours}h ${uptimeMinutes % 60}m`;
	} else {
		uptime = `${uptimeMinutes}m`;
	}

	return { running: true, pid: instance.pid, uptime };
}

// Initialize on load
loadRunningInstances();
