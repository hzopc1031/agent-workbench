export const backgroundClis = { codebuddy: 'CodeBuddy CLI', claude: 'Claude Code CLI', zcode: 'ZCode CLI（智谱）', grok: 'Grok CLI（xAI）' };
export const isBackgroundCli = cli => Object.hasOwn(backgroundClis, cli);
export const executionClis = ['codex', 'agy', 'dsh', ...Object.keys(backgroundClis)];
