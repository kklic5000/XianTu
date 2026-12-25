/**
 * 全存档备份：把所有角色（含「上次对话」最新进度）打包成一个
 * dad.bundle(type=backup)。
 *
 * 存档平时只住在浏览器 IndexedDB，清网站资料或换电脑即全部消失；
 * 每日自动备份（角色管理页可关闭）保证手边永远有一份最近的进度。
 * 落点二选一：
 * - 已设定 GitHub 私人 repo：自动 commit 到该 repo（附版本历史），失败时退回本机下载
 * - 未设定：下载到本机下载文件夹
 * 还原：角色管理页点「导入」选备份档，或「从 GitHub 还原」。
 */
import { createDadBundle } from './dadBundle';
import { downloadText } from './gameDisplay';
import { toast } from './toast';
import { isSaveDataV3, migrateSaveDataToLatest } from './saveMigration';

const AUTO_BACKUP_KEY = 'xiantu_auto_backup_enabled';
const LAST_BACKUP_KEY = 'xiantu_last_backup_date';
const GITHUB_CONFIG_KEY = 'xiantu_github_backup_config';
const GITHUB_BACKUP_PATH = 'xiantu-backup.json';

const pad = (n: number) => String(n).padStart(2, '0');

export function localDateString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isAutoBackupEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_BACKUP_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setAutoBackupEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_BACKUP_KEY, enabled ? '1' : '0');
  } catch {
    // localStorage 不可用时静默失败
  }
}

function markBackedUpToday(): void {
  try {
    localStorage.setItem(LAST_BACKUP_KEY, localDateString());
  } catch {
    // 忽略
  }
}

/** 尽量迁移到 V3 再备份；失败时备份原始数据，保证「能备份」 */
function toExportable(raw: unknown): unknown {
  if (!raw) return raw;
  try {
    return isSaveDataV3(raw as any) ? raw : migrateSaveDataToLatest(raw as any).migrated;
  } catch (e) {
    console.warn('[全存档备份] 迁移失败，备份原始数据', e);
    return raw;
  }
}

/**
 * 打包全部角色成 backup bundle。
 * characterList 为 characterStore.rootState.角色列表。
 */
export async function buildFullBackupBundle(
  characterList: Record<string, any>,
): Promise<{ bundle: ReturnType<typeof createDadBundle>; count: number }> {
  const { loadSaveData } = await import('./indexedDBManager');
  const characters: Array<{ 角色ID: string; 角色信息: any; 存档列表: any[] }> = [];

  for (const [charId, character] of Object.entries(characterList || {})) {
    if (!character) continue;
    const slots = Object.values(character.存档列表 || {}) as any[];
    const saves: any[] = [];
    for (const save of slots) {
      if (!save) continue;
      const slotKey = save.id || save.存档名;
      if (!slotKey) continue;
      const data = await loadSaveData(charId, slotKey);
      if (!data) {
        console.warn(`[全存档备份] 角色 ${charId} 存档「${save.存档名}」数据为空，跳过`);
        continue;
      }
      saves.push({ ...save, 存档数据: toExportable(data) });
    }
    characters.push({
      角色ID: charId,
      角色信息: JSON.parse(JSON.stringify(character)),
      存档列表: saves,
    });
  }

  if (!characters.length) throw new Error('没有可备份的角色');
  return { bundle: createDadBundle('backup', { characters }), count: characters.length };
}

/** 打包全部角色并下载备份档到本机，返回备份的角色数。 */
export async function downloadFullBackup(characterList: Record<string, any>): Promise<number> {
  const { bundle, count } = await buildFullBackupBundle(characterList);
  downloadText(`仙途-全存档备份-${localDateString()}.json`, JSON.stringify(bundle, null, 2));
  markBackedUpToday();
  return count;
}

// ============ GitHub 私人 repo 云端备份 ============

export interface GitHubBackupConfig {
  /** owner/repo，例如 kklic5000/xiantu-saves */
  repo: string;
  /** fine-grained PAT，只需该 repo 的 Contents 读写权限；仅存于本机浏览器 */
  token: string;
}

export function getGitHubBackupConfig(): GitHubBackupConfig | null {
  try {
    const raw = localStorage.getItem(GITHUB_CONFIG_KEY);
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    if (cfg && typeof cfg.repo === 'string' && typeof cfg.token === 'string' && cfg.repo.includes('/') && cfg.token) {
      return { repo: cfg.repo.trim(), token: cfg.token.trim() };
    }
    return null;
  } catch {
    return null;
  }
}

export function setGitHubBackupConfig(cfg: GitHubBackupConfig | null): void {
  try {
    if (cfg) localStorage.setItem(GITHUB_CONFIG_KEY, JSON.stringify(cfg));
    else localStorage.removeItem(GITHUB_CONFIG_KEY);
  } catch {
    // 忽略
  }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function githubApi(cfg: GitHubBackupConfig, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function githubErrorMessage(status: number): string {
  if (status === 401) return 'GitHub token 无效或已过期，请重新建立 token 并更新设定';
  if (status === 403) return 'GitHub 拒绝存取（token 权限不足或触发速率限制）';
  if (status === 404) return '找不到该 repo，或 token 没有该 repo 的权限';
  return `GitHub API 错误（HTTP ${status}）`;
}

/** 测试连线：确认 repo 存在、token 可用，并回报是否為私人 repo。 */
export async function testGitHubBackupConfig(
  cfg: GitHubBackupConfig,
): Promise<{ fullName: string; isPrivate: boolean }> {
  const res = await githubApi(cfg, 'GET', `/repos/${cfg.repo}`);
  if (!res.ok) throw new Error(githubErrorMessage(res.status));
  const data = await res.json();
  return { fullName: data.full_name || cfg.repo, isPrivate: !!data.private };
}

/** 把全存档备份 commit 到 GitHub 私人 repo，返回备份的角色数。 */
export async function uploadBackupToGitHub(characterList: Record<string, any>): Promise<number> {
  const cfg = getGitHubBackupConfig();
  if (!cfg) throw new Error('尚未设定 GitHub 备份');
  const { bundle, count } = await buildFullBackupBundle(characterList);
  const content = utf8ToBase64(JSON.stringify(bundle, null, 2));

  const putOnce = async (): Promise<Response> => {
    let sha: string | undefined;
    const getRes = await githubApi(cfg, 'GET', `/repos/${cfg.repo}/contents/${GITHUB_BACKUP_PATH}`);
    if (getRes.ok) {
      const data = await getRes.json();
      sha = data.sha;
    } else if (getRes.status !== 404) {
      throw new Error(githubErrorMessage(getRes.status));
    }
    return githubApi(cfg, 'PUT', `/repos/${cfg.repo}/contents/${GITHUB_BACKUP_PATH}`, {
      message: `仙途全存档备份 ${localDateString()}`,
      content,
      ...(sha ? { sha } : {}),
    });
  };

  let res = await putOnce();
  if (res.status === 409) res = await putOnce(); // sha 冲突时重抓再送一次
  if (!res.ok) throw new Error(githubErrorMessage(res.status));
  markBackedUpToday();
  return count;
}

function base64ToUtf8(b64: string): string {
  const binary = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** 从 GitHub 私人 repo 拉回最新备份，返回角色清单（与备份档 payload.characters 同格式）。 */
export async function fetchBackupFromGitHub(): Promise<any[]> {
  const cfg = getGitHubBackupConfig();
  if (!cfg) throw new Error('尚未设定 GitHub 备份');
  // 备份档通常数 MB：Contents API 只回 metadata（content 为空），
  // 要拿 sha 再走 Git Blobs API 的 raw media type 读原档（上限 100MB）。
  const metaRes = await githubApi(cfg, 'GET', `/repos/${cfg.repo}/contents/${GITHUB_BACKUP_PATH}`);
  if (metaRes.status === 404) throw new Error('GitHub repo 里还没有备份档（或 token 缺 Contents 权限），请先在原电脑按「立即备份全部」');
  if (!metaRes.ok) throw new Error(githubErrorMessage(metaRes.status));
  const meta = await metaRes.json();

  let text = '';
  if (meta.content && meta.encoding === 'base64') {
    text = base64ToUtf8(meta.content);
  } else if (meta.sha) {
    const blobRes = await fetch(`https://api.github.com/repos/${cfg.repo}/git/blobs/${meta.sha}`, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/vnd.github.raw+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!blobRes.ok) throw new Error(githubErrorMessage(blobRes.status));
    text = await blobRes.text();
  }
  if (!text) throw new Error('备份档内容为空');

  const parsed = JSON.parse(text);
  const characters = parsed?.payload?.characters;
  if (parsed?.type !== 'backup' || !Array.isArray(characters) || !characters.length) {
    const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 6).join('/') : '无';
    throw new Error(`GitHub 上的备份档格式不正确（type=${parsed?.type ?? '无'}，栏位=${keys}，大小=${text.length}）`);
  }
  return characters;
}

export interface GitHubBackupInfo {
  repo: string;
  /** 备份档大小（bytes） */
  size: number;
  /** 最新一次备份 commit 时间（ISO），查不到时为 null */
  committedAt: string | null;
  message: string | null;
}

/** 查询云端最新备份状态；repo 里还没有备份档时返回 null。 */
export async function fetchGitHubBackupInfo(): Promise<GitHubBackupInfo | null> {
  const cfg = getGitHubBackupConfig();
  if (!cfg) return null;
  const metaRes = await githubApi(cfg, 'GET', `/repos/${cfg.repo}/contents/${GITHUB_BACKUP_PATH}`);
  if (metaRes.status === 404) return null;
  if (!metaRes.ok) throw new Error(githubErrorMessage(metaRes.status));
  const meta = await metaRes.json();
  let committedAt: string | null = null;
  let message: string | null = null;
  try {
    const commitsRes = await githubApi(
      cfg, 'GET', `/repos/${cfg.repo}/commits?path=${GITHUB_BACKUP_PATH}&per_page=1`,
    );
    if (commitsRes.ok) {
      const commits = await commitsRes.json();
      if (Array.isArray(commits) && commits.length) {
        committedAt = commits[0]?.commit?.committer?.date || commits[0]?.commit?.author?.date || null;
        message = commits[0]?.commit?.message || null;
      }
    }
  } catch {
    // commit 时间查不到不影响主要资讯
  }
  return { repo: cfg.repo, size: meta.size || 0, committedAt, message };
}

/**
 * 逐一还原备份中的角色（备份档导入与 GitHub 还原共用）。
 * importCharacter 为 characterStore.importCharacter。
 * 提供 overwrite 时，同名角色先删除再汇入（双电脑同步用）；呼叫端须先向使用者确认。
 */
export async function importBackupCharacters(
  list: any[],
  importCharacter: (data: any) => Promise<unknown>,
  overwrite?: {
    existingIdByName: (name: string) => string | null;
    deleteCharacter: (id: string) => Promise<unknown>;
  },
): Promise<{ ok: number; failed: string[]; overwritten: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  const overwritten: string[] = [];
  for (const c of list) {
    const name = c?.角色信息?.角色?.名字 || '未知角色';
    try {
      if (overwrite) {
        const existingId = overwrite.existingIdByName(name);
        if (existingId) {
          await overwrite.deleteCharacter(existingId);
          overwritten.push(name);
        }
      }
      const characterData = c.角色信息;
      characterData.存档列表 = {};
      if (Array.isArray(c.存档列表)) {
        characterData._导入存档列表 = c.存档列表;
      }
      await importCharacter(characterData);
      ok++;
    } catch (error) {
      console.error('还原角色失败', error);
      failed.push(name);
    }
  }
  return { ok, failed, overwritten };
}

/**
 * 每日自动备份：开关开启且今天还没备份过时执行。
 * 已设定 GitHub 时优先上云，失败退回本机下载；未设定则直接本机下载。
 * 在每回合成功后调用即可，内部按日期节流，同日只跑一次。
 */
export async function maybeDailyAutoBackup(characterList: Record<string, any>): Promise<void> {
  if (!isAutoBackupEnabled()) return;
  if (!characterList || !Object.keys(characterList).length) return;
  let last = '';
  try {
    last = localStorage.getItem(LAST_BACKUP_KEY) || '';
  } catch {
    // 忽略
  }
  if (last === localDateString()) return;

  if (getGitHubBackupConfig()) {
    try {
      const count = await uploadBackupToGitHub(characterList);
      toast.info(`已自动备份全部存档（${count} 个角色）到 GitHub 私人 repo`);
      return;
    } catch (e) {
      console.warn('[自动备份] GitHub 上云失败，退回本机下载', e);
      const count = await downloadFullBackup(characterList);
      toast.warning(
        `GitHub 云端备份失败（${e instanceof Error ? e.message : '未知错误'}），已改下载到本机（${count} 个角色）`,
      );
      return;
    }
  }

  const count = await downloadFullBackup(characterList);
  toast.info(`已自动备份全部存档（${count} 个角色）到下载文件夹，可在角色管理页关闭每日备份`);
}
