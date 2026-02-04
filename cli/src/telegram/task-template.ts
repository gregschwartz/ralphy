/**
 * Task template generation using Claude Code
 */

import { spawn } from "node:child_process";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import type { Priority } from "./types.ts";
import { ensureTasksDir, getTaskFilename } from "./projects.ts";

/**
 * Task template structure
 */
export interface TaskTemplate {
	title: string;
	priority: Priority;
	description: string;
	acceptance_criteria: string[];
	technical_notes?: string;
	estimated_complexity?: "low" | "medium" | "high";
	related_files?: string[];
	completed: boolean;
}

/**
 * Use Claude Code to analyze the task and fill out the template
 */
export async function generateTaskTemplate(
	taskDescription: string,
	priority: Priority,
	projectPath: string,
): Promise<{ success: boolean; template?: TaskTemplate; error?: string }> {
	// Read project context if available
	let projectContext = "";

	// Check for ralphy config
	const configPath = join(projectPath, ".ralphy", "config.yaml");
	if (existsSync(configPath)) {
		try {
			const config = readFileSync(configPath, "utf-8");
			projectContext += `\n\nProject config (.ralphy/config.yaml):\n${config}`;
		} catch {
			// Ignore
		}
	}

	// Check for package.json
	const packagePath = join(projectPath, "package.json");
	if (existsSync(packagePath)) {
		try {
			const pkg = readFileSync(packagePath, "utf-8");
			const parsed = JSON.parse(pkg);
			projectContext += `\n\nProject: ${parsed.name || "unknown"}\nDescription: ${parsed.description || "N/A"}`;
		} catch {
			// Ignore
		}
	}

	// Check for README
	const readmePath = join(projectPath, "README.md");
	if (existsSync(readmePath)) {
		try {
			const readme = readFileSync(readmePath, "utf-8");
			// Only include first 500 chars of README
			projectContext += `\n\nREADME excerpt:\n${readme.slice(0, 500)}...`;
		} catch {
			// Ignore
		}
	}

	const prompt = `You are a task analyzer for a coding project. Based on the user's task description, generate a structured task template.

Task description from user: "${taskDescription}"
Priority: ${priority}
${projectContext}

Generate a JSON response with this exact structure:
{
  "title": "A clear, actionable task title (max 80 chars)",
  "description": "Detailed description of what needs to be done",
  "acceptance_criteria": ["Criterion 1", "Criterion 2", "..."],
  "technical_notes": "Any technical considerations or approach suggestions",
  "estimated_complexity": "low|medium|high",
  "related_files": ["Paths to files that might need changes, if you can infer them"]
}

Be concise but thorough. Focus on actionable items.
ONLY output the JSON, nothing else.`;

	return new Promise((resolve) => {
		const proc = spawn("claude", ["-p", prompt], {
			stdio: ["pipe", "pipe", "pipe"],
			cwd: projectPath,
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
				// Fall back to basic template if Claude fails
				console.error("Claude template generation failed:", stderr);
				resolve({
					success: true,
					template: createBasicTemplate(taskDescription, priority),
				});
				return;
			}

			try {
				// Extract JSON from response (Claude might wrap it in markdown)
				let jsonStr = stdout.trim();
				const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
				if (jsonMatch) {
					jsonStr = jsonMatch[1].trim();
				}

				const parsed = JSON.parse(jsonStr);

				const template: TaskTemplate = {
					title: parsed.title || taskDescription.slice(0, 80),
					priority,
					description: parsed.description || taskDescription,
					acceptance_criteria: parsed.acceptance_criteria || ["Task completed as described"],
					technical_notes: parsed.technical_notes,
					estimated_complexity: parsed.estimated_complexity,
					related_files: parsed.related_files,
					completed: false,
				};

				resolve({ success: true, template });
			} catch (parseError) {
				// Fall back to basic template
				resolve({
					success: true,
					template: createBasicTemplate(taskDescription, priority),
				});
			}
		});

		// Handle timeout
		setTimeout(() => {
			proc.kill();
			resolve({
				success: true,
				template: createBasicTemplate(taskDescription, priority),
			});
		}, 60000); // 60 second timeout
	});
}

/**
 * Create a basic template without AI
 */
function createBasicTemplate(description: string, priority: Priority): TaskTemplate {
	// Try to extract a title from the first line or first sentence
	const firstLine = description.split("\n")[0];
	const title = firstLine.length > 80 ? firstLine.slice(0, 77) + "..." : firstLine;

	return {
		title,
		priority,
		description,
		acceptance_criteria: ["Task completed as described", "Code passes tests", "No regressions introduced"],
		completed: false,
	};
}

/**
 * Save task template to project's tasks directory
 */
export function saveTaskTemplate(template: TaskTemplate, projectPath: string): string {
	const tasksDir = ensureTasksDir(projectPath);
	const filename = getTaskFilename(tasksDir, template.priority);
	const filepath = join(tasksDir, filename);

	// Convert to YAML-friendly format
	const yamlContent = {
		tasks: [
			{
				title: template.title,
				completed: template.completed,
				priority: template.priority,
				description: template.description,
				acceptance_criteria: template.acceptance_criteria,
				...(template.technical_notes && { technical_notes: template.technical_notes }),
				...(template.estimated_complexity && { estimated_complexity: template.estimated_complexity }),
				...(template.related_files?.length && { related_files: template.related_files }),
			},
		],
	};

	writeFileSync(filepath, YAML.stringify(yamlContent), "utf-8");

	return filepath;
}

/**
 * Append task to existing tasks file or create new one
 */
export function appendTaskToFile(template: TaskTemplate, projectPath: string, existingFile?: string): string {
	const tasksDir = ensureTasksDir(projectPath);

	// If no existing file specified, look for a PRD.md or tasks.yaml
	let targetFile = existingFile;
	if (!targetFile) {
		const prdPath = join(projectPath, "PRD.md");
		const tasksPath = join(tasksDir, "tasks.yaml");

		if (existsSync(tasksPath)) {
			targetFile = tasksPath;
		} else if (existsSync(prdPath)) {
			// Append to PRD.md
			targetFile = prdPath;
		} else {
			// Create new task file
			return saveTaskTemplate(template, projectPath);
		}
	}

	if (targetFile.endsWith(".yaml") || targetFile.endsWith(".yml")) {
		// Append to YAML file
		try {
			const content = readFileSync(targetFile, "utf-8");
			const data = YAML.parse(content) || { tasks: [] };

			data.tasks = data.tasks || [];
			data.tasks.push({
				title: template.title,
				completed: template.completed,
				priority: template.priority,
				description: template.description,
				acceptance_criteria: template.acceptance_criteria,
				...(template.technical_notes && { technical_notes: template.technical_notes }),
				...(template.estimated_complexity && { estimated_complexity: template.estimated_complexity }),
				...(template.related_files?.length && { related_files: template.related_files }),
			});

			writeFileSync(targetFile, YAML.stringify(data), "utf-8");
			return targetFile;
		} catch {
			// Create new file if append fails
			return saveTaskTemplate(template, projectPath);
		}
	} else if (targetFile.endsWith(".md")) {
		// Append to markdown file
		try {
			let content = readFileSync(targetFile, "utf-8");

			const taskMarkdown = `\n- [ ] ${template.title}\n`;
			content += taskMarkdown;

			writeFileSync(targetFile, content, "utf-8");
			return targetFile;
		} catch {
			return saveTaskTemplate(template, projectPath);
		}
	}

	return saveTaskTemplate(template, projectPath);
}
