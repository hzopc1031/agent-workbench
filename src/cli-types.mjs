export const backgroundClis = { codebuddy: 'CodeBuddy CLI', claude: 'Claude Code CLI' };
export const isBackgroundCli = cli => Object.hasOwn(backgroundClis, cli);
export const executionClis = ['codex', 'agy', 'dsh', ...Object.keys(backgroundClis)];
