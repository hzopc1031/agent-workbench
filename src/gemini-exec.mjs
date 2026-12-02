import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';

function parseGeminiReply(stdout) {
  const raw = stdout.trim();
  if (!raw) throw new Error('Gemini CLI 未返回可用的结果');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed.error) throw new Error(typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || 'Gemini CLI 返回错误'));
      const text = parsed.response ?? parsed.text ?? parsed.output ?? '';
      if (typeof text === 'string' && text.trim()) {
        return { text: text.trim(), sessionId: parsed.session_id ?? parsed.sessionId ?? null };
      }
    } catch (error) {
      if (error.message && !error.message.includes('JSON')) throw error;
    }
  }
  return { text: raw, sessionId: null };
}

function executeGemini(cwd, prompt, cliDirectory, { model, sessionId } = {}) {
  const exe = findCli('gemini', '.cmd', cliDirectory);
  if (!exe) throw new Error('未找到 Gemini CLI，请检查安装目录');
  const chosenModel = model || process.env.GEMINI_MODEL || '';
  const args = [
    '-p', '',
    '--output-format', 'json',
    '--approval-mode', 'plan',
    '--skip-trust',
    ...(chosenModel ? ['-m', chosenModel] : []),
    ...(sessionId ? ['--resume', sessionId] : [])
  ];
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { cwd, windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const msg = String(stderr || stdout || '');
        if (error.killed) return reject(new Error('Gemini CLI 执行超时'));
        if (/auth|login|credential|api.?key|oauth|unauthenticated/i.test(msg)) {
          return reject(new Error('Gemini CLI 尚未登录认证，请在服务器完成 gemini 登录或配置 GEMINI_API_KEY'));
        }
        return reject(new Error('Gemini CLI 执行失败，请检查模型、登录状态和网络连接'));
      }
      try {
        resolve(parseGeminiReply(stdout));
      } catch (parseError) {
        reject(new Error(parseError.message || 'Gemini CLI 未返回可用的结果'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

export async function runGeminiText(cwd, prompt, cliDirectory, model) {
  const { text } = await executeGemini(cwd, prompt, cliDirectory, { model });
  return text.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1').trim();
}

export function runGeminiConversation(cwd, prompt, cliDirectory, sessionId, model) {
  return executeGemini(cwd, prompt, cliDirectory, { sessionId, model });
}
