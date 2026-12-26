import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import type { DiscoveredProxyConfig, ProxyClientScanResult } from '../shared/types';
import {
  detectEncryptedConfigFormat,
  MAX_PROXY_IMPORT_BYTES,
  parseAndSanitizeProxyPayload,
  type ParsedProxyPayloadResult,
  type ParseProxyPayloadOptions
} from './proxyNodePoolService';

interface InternalDiscoveredEntry {
  summary: DiscoveredProxyConfig;
  subscriptionUrl?: string;
  parsed?: ParsedProxyPayloadResult;
}

export interface ScanProxyClientsOptions {
  homeDir?: string;
  allowLoopbackForTesting?: boolean;
}

const MAX_RETAINED_SCAN_SESSIONS = 8;

const NON_PROFILE_YAML_BASENAMES = new Set<string>([
  'profiles.yaml',
  'profiles.yml',
  'profile.yaml',
  'profile.yml',
  'verge.yaml',
  'verge.yml',
  'nyanpasu.yaml',
  'nyanpasu.yml',
  'party.yaml',
  'party.yml',
  'dns.yaml',
  'dns.yml',
  'service.yaml'
]);

function isSafePathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
  );
}

function safeReadRegularFile(filePath: string): Buffer | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const lst = fs.lstatSync(filePath);
    // Refuse symlinks pointing outside or directories/FIFOs/devices
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return null;
    }
    if (lst.size <= 0 || lst.size > MAX_PROXY_IMPORT_BYTES) {
      return null;
    }
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

function safeListFilesInDir(dirPath: string): string[] {
  try {
    if (!fs.existsSync(dirPath)) {
      return [];
    }
    const lst = fs.lstatSync(dirPath);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      return [];
    }
    return fs
      .readdirSync(dirPath)
      .filter((name) => !name.startsWith('.'))
      .sort((a, b) => a.localeCompare(b))
      .map((name) => path.join(dirPath, name));
  } catch {
    return [];
  }
}

function sanitizeHttpSubscriptionUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export class ProxyClientScanner {
  private readonly sessions = new Map<string, Map<string, InternalDiscoveredEntry>>();
  private readonly sessionOrder: string[] = [];
  private testScanOverrides: ScanProxyClientsOptions | null = null;

  public setTestScanOverrides(overrides: ScanProxyClientsOptions | null): void {
    this.testScanOverrides = overrides ? { ...overrides } : null;
  }

  public clearSessions(): void {
    this.sessions.clear();
    this.sessionOrder.length = 0;
  }

  public resolveDiscoveredForImport(
    configId: string,
    sessionHandleId?: string
  ): {
    clientName: string;
    configName: string;
    subscriptionUrl?: string;
    parsed: ParsedProxyPayloadResult;
  } {
    let hit: InternalDiscoveredEntry | undefined;

    if (sessionHandleId && this.sessions.has(sessionHandleId)) {
      hit = this.sessions.get(sessionHandleId)?.get(configId);
    } else {
      for (let i = this.sessionOrder.length - 1; i >= 0; i--) {
        const sid = this.sessionOrder[i];
        const found = this.sessions.get(sid)?.get(configId);
        if (found) {
          hit = found;
          break;
        }
      }
    }

    if (!hit) {
      throw new Error('扫描会话已过期或未找到该客户端配置，请重新点击「扫描本机代理客户端」后再导入');
    }
    if (hit.summary.error) {
      throw new Error(hit.summary.error);
    }
    if (!hit.parsed || hit.parsed.nodes.length === 0) {
      throw new Error(`客户端配置 "${hit.summary.name}" 中没有可导入的有效代理节点`);
    }

    return {
      clientName: hit.summary.client,
      configName: hit.summary.name,
      subscriptionUrl: hit.subscriptionUrl,
      parsed: hit.parsed
    };
  }

  /**
   * Pure read-only scan across known macOS proxy client configuration directories.
   * - Never launches any external client binary;
   * - Never writes, touches, or modifies any file (`mtime` 100% preserved);
   * - Never executes Clash Verge / Mihomo Party JS/Lua override scripts;
   * - Never leaks local file paths, subscription URLs, or node credentials over IPC.
   */
  public scan(options: ScanProxyClientsOptions = {}): ProxyClientScanResult {
    const effectiveHome =
      options.homeDir || this.testScanOverrides?.homeDir || os.homedir();
    const homeDir = path.resolve(effectiveHome);
    const sessionHandleId = `pscan-${crypto.randomBytes(8).toString('hex')}`;
    const scannedAt = new Date().toISOString();
    const parseOpts: ParseProxyPayloadOptions = {
      allowLoopbackForTesting:
        options.allowLoopbackForTesting ??
        this.testScanOverrides?.allowLoopbackForTesting
    };

    const entriesMap = new Map<string, InternalDiscoveredEntry>();
    const results: DiscoveredProxyConfig[] = [];

    const registerEntry = (params: {
      client: string;
      name: string;
      current: boolean;
      subscriptionUrl?: string;
      parsed?: ParsedProxyPayloadResult;
      explicitError?: string;
    }): void => {
      const id = `dcfg-${crypto.randomBytes(6).toString('hex')}`;
      const explicitErr = params.explicitError ?? params.parsed?.encryptedError;
      if (explicitErr) {
        const summary: DiscoveredProxyConfig = {
          id,
          sessionHandleId,
          client: params.client,
          name: params.name,
          current: params.current,
          nodeCount: 0,
          skippedCount: 0,
          refreshable: false,
          error: explicitErr
        };
        entriesMap.set(id, { summary });
        results.push(summary);
        return;
      }

      const parsed = params.parsed;
      if (!parsed) {
        return;
      }
      const nodeCount = parsed.nodes.length;
      const skippedCount = parsed.skippedIssues.length;
      if (nodeCount === 0 && skippedCount === 0) {
        return;
      }

      const effectiveSubUrl = params.subscriptionUrl ?? parsed.managedSubscriptionUrl;
      let warning: string | undefined;
      let error: string | undefined;

      if (nodeCount === 0 && skippedCount > 0) {
        error =
          parsed.skippedIssues[0]?.reason ??
          `检测到 ${skippedCount} 个不兼容或回环节点，无有效上游节点可导入`;
      } else if (skippedCount > 0) {
        const topReason = parsed.skippedIssues[0]?.reason;
        warning = topReason
          ? `已自动过滤 ${skippedCount} 个受限项（如：${topReason}）`
          : `已自动跳过 ${skippedCount} 个不兼容节点`;
      }

      const summary: DiscoveredProxyConfig = {
        id,
        sessionHandleId,
        client: params.client,
        name: params.name,
        current: params.current,
        nodeCount,
        skippedCount,
        refreshable: Boolean(effectiveSubUrl) && nodeCount > 0,
        ...(warning ? { warning } : {}),
        ...(error ? { error } : {})
      };

      entriesMap.set(id, {
        summary,
        subscriptionUrl: effectiveSubUrl,
        parsed
      });
      results.push(summary);
    };

    const inspectRawConfigFile = (params: {
      client: string;
      filePath: string;
      displayName: string;
      current: boolean;
      subscriptionUrl?: string;
      formatHint?: ParseProxyPayloadOptions['formatHint'];
    }): void => {
      const buf = safeReadRegularFile(params.filePath);
      if (!buf) {
        return;
      }
      const enc = detectEncryptedConfigFormat(buf);
      if (enc.encrypted) {
        registerEntry({
          client: params.client,
          name: params.displayName,
          current: params.current,
          explicitError: enc.message
        });
        return;
      }
      try {
        const parsed = parseAndSanitizeProxyPayload(buf, {
          ...parseOpts,
          formatHint: params.formatHint ?? 'auto'
        });
        registerEntry({
          client: params.client,
          name: params.displayName,
          current: params.current,
          subscriptionUrl: params.subscriptionUrl,
          parsed
        });
      } catch {
        // Ignore unrelated YAML/JSON runtime metadata files without throwing
      }
    };

    // Helper for Clash Verge Rev / Clash Nyanpasu / Clash Party indexed `profiles.yaml` / `profile.yaml`
    const scanIndexedClashClientDir = (params: {
      client: string;
      baseDir: string;
      indexFilenames: string[];
      extraFallbackFiles?: string[];
    }): void => {
      if (!fs.existsSync(params.baseDir)) {
        return;
      }
      const visitedFiles = new Set<string>();

      for (const indexName of params.indexFilenames) {
        const indexFile = path.join(params.baseDir, indexName);
        const indexBuf = safeReadRegularFile(indexFile);
        if (!indexBuf) {
          continue;
        }
        visitedFiles.add(path.resolve(indexFile));
        const enc = detectEncryptedConfigFormat(indexBuf);
        if (enc.encrypted) {
          registerEntry({
            client: params.client,
            name: indexName,
            current: false,
            explicitError: enc.message
          });
          continue;
        }

        try {
          const doc = YAML.parse(indexBuf.toString('utf8'), { maxAliasCount: 32 }) as Record<
            string,
            unknown
          > | null;
          if (!doc || typeof doc !== 'object') {
            continue;
          }
          const rawCurrent = doc.current;
          const currentIds = new Set<string>();
          if (typeof rawCurrent === 'string' && rawCurrent.trim()) {
            currentIds.add(rawCurrent.trim());
          } else if (Array.isArray(rawCurrent)) {
            for (const c of rawCurrent) {
              if (typeof c === 'string' && c.trim()) {
                currentIds.add(c.trim());
              }
            }
          }

          const items = Array.isArray(doc.items) ? doc.items : [];
          for (const rawItem of items) {
            if (!rawItem || typeof rawItem !== 'object') {
              continue;
            }
            const item = rawItem as Record<string, unknown>;
            const itemType = String(item.type ?? 'remote')
              .trim()
              .toLowerCase();
            // Strictly skip JS/YAML override scripts (`script`, `merge`) — never execute or import overrides!
            if (itemType === 'script' || itemType === 'merge') {
              continue;
            }

            const uid = String(item.uid ?? item.id ?? '').trim();
            const fileField = String(item.file ?? (uid ? `${uid}.yaml` : '')).trim();
            if (!fileField) {
              continue;
            }

            const candidatePaths = [
              path.join(params.baseDir, 'profiles', fileField),
              path.join(params.baseDir, fileField)
            ];
            let targetFile: string | null = null;
            for (const cp of candidatePaths) {
              if (isSafePathInsideRoot(params.baseDir, cp) && fs.existsSync(cp)) {
                targetFile = cp;
                break;
              }
            }
            if (!targetFile) {
              continue;
            }

            visitedFiles.add(path.resolve(targetFile));
            const label =
              String(item.name ?? item.desc ?? '').trim() ||
              path.basename(targetFile, path.extname(targetFile));
            const subUrl = sanitizeHttpSubscriptionUrl(item.url);
            const isCurrent = Boolean(
              (uid && currentIds.has(uid)) ||
                (fileField && currentIds.has(fileField))
            );

            inspectRawConfigFile({
              client: params.client,
              filePath: targetFile,
              displayName: label,
              current: isCurrent,
              subscriptionUrl: subUrl,
              formatHint: 'clash-yaml'
            });
          }
        } catch {
          // Ignore malformed index file and fall back to scanning profiles/
        }
      }

      // Scan any unindexed files under `profiles/`
      const profilesSubdir = path.join(params.baseDir, 'profiles');
      for (const fp of safeListFilesInDir(profilesSubdir)) {
        const resolved = path.resolve(fp);
        if (visitedFiles.has(resolved) || !isSafePathInsideRoot(params.baseDir, resolved)) {
          continue;
        }
        const ext = path.extname(fp).toLowerCase();
        // Skip `.js` / `.lua` enhancement scripts unconditionally
        if (ext === '.js' || ext === '.cjs' || ext === '.mjs' || ext === '.lua') {
          continue;
        }
        if (ext === '.yaml' || ext === '.yml' || ext === '.enc' || ext === '.dat' || ext === '.bin') {
          visitedFiles.add(resolved);
          inspectRawConfigFile({
            client: params.client,
            filePath: fp,
            displayName: path.basename(fp, ext),
            current: false,
            formatHint: 'clash-yaml'
          });
        }
      }

      // Optional fallback runtime config files (e.g. `work/config.yaml`, `clash-verge.yaml`)
      // Only include if no indexed profiles yielded nodes or if file was not yet visited
      for (const relFallback of params.extraFallbackFiles ?? []) {
        const fbPath = path.join(params.baseDir, relFallback);
        const resolvedFb = path.resolve(fbPath);
        if (
          visitedFiles.has(resolvedFb) ||
          !isSafePathInsideRoot(params.baseDir, resolvedFb) ||
          !fs.existsSync(resolvedFb)
        ) {
          continue;
        }
        // If we already discovered >= 1 profile for this client, skip duplicate generated runtime config
        if (results.some((r) => r.client === params.client && r.nodeCount > 0)) {
          continue;
        }
        visitedFiles.add(resolvedFb);
        inspectRawConfigFile({
          client: params.client,
          filePath: fbPath,
          displayName: path.basename(fbPath, path.extname(fbPath)),
          current: true,
          formatHint: 'clash-yaml'
        });
      }
    };

    // 1. Clash Verge Rev
    for (const vergeDir of [
      path.join(
        homeDir,
        'Library',
        'Application Support',
        'io.github.clash-verge-rev.clash-verge-rev'
      ),
      path.join(homeDir, 'Library', 'Application Support', 'clash-verge')
    ]) {
      scanIndexedClashClientDir({
        client: 'Clash Verge Rev',
        baseDir: vergeDir,
        indexFilenames: ['profiles.yaml', 'profiles.yml'],
        extraFallbackFiles: ['clash-verge.yaml', 'config.yaml']
      });
    }

    // 2. ClashX & ClashX Meta
    const scanPlainClashDir = (clientLabel: string, dirPath: string): void => {
      const files = safeListFilesInDir(dirPath);
      const yamlFiles = files.filter((fp) => {
        const ext = path.extname(fp).toLowerCase();
        const base = path.basename(fp).toLowerCase();
        if (NON_PROFILE_YAML_BASENAMES.has(base)) {
          return false;
        }
        return ext === '.yaml' || ext === '.yml' || ext === '.age' || ext === '.enc';
      });
      for (const fp of yamlFiles) {
        const base = path.basename(fp);
        const nameNoExt = path.basename(fp, path.extname(fp));
        const isDefaultActive = base.toLowerCase() === 'config.yaml' || base.toLowerCase() === 'config.yml';
        inspectRawConfigFile({
          client: clientLabel,
          filePath: fp,
          displayName: nameNoExt,
          current: isDefaultActive,
          formatHint: 'clash-yaml'
        });
      }
    };
    scanPlainClashDir('ClashX', path.join(homeDir, '.config', 'clash'));
    scanPlainClashDir('ClashX Meta', path.join(homeDir, '.config', 'clash.meta'));

    // 3. Clash Party (formerly Mihomo Party)
    for (const partyDir of [
      path.join(homeDir, 'Library', 'Application Support', 'mihomo-party'),
      path.join(homeDir, 'Library', 'Application Support', 'clash-party')
    ]) {
      scanIndexedClashClientDir({
        client: 'Clash Party',
        baseDir: partyDir,
        indexFilenames: ['profile.yaml', 'profile.yml', 'profiles.yaml'],
        extraFallbackFiles: ['work/config.yaml', 'config.yaml']
      });
    }

    // 4. Clash Nyanpasu
    for (const nyanDir of [
      path.join(homeDir, 'Library', 'Application Support', 'clash-nyanpasu'),
      path.join(homeDir, 'Library', 'Application Support', 'moe.elaina.clash.nyanpasu'),
      path.join(homeDir, '.config', 'clash-nyanpasu')
    ]) {
      scanIndexedClashClientDir({
        client: 'Clash Nyanpasu',
        baseDir: nyanDir,
        indexFilenames: ['profiles.yaml', 'profiles.yml'],
        extraFallbackFiles: ['clash-nyanpasu.yaml', 'config.yaml']
      });
    }

    // 5. FlClash
    for (const flDir of [
      path.join(homeDir, 'Library', 'Application Support', 'com.follow', 'FlClash'),
      path.join(homeDir, 'Library', 'Application Support', 'FlClash')
    ]) {
      if (!fs.existsSync(flDir)) {
        continue;
      }
      const flVisited = new Set<string>();
      // Optional FlClash `config.json` / `preferences.json` profile metadata lookup (read-only)
      const flMetaById = new Map<
        string,
        { label?: string; url?: string; current?: boolean }
      >();
      for (const metaName of ['config.json', 'preferences.json']) {
        const metaPath = path.join(flDir, metaName);
        const metaBuf = safeReadRegularFile(metaPath);
        if (!metaBuf) {
          continue;
        }
        flVisited.add(path.resolve(metaPath));
        const enc = detectEncryptedConfigFormat(metaBuf);
        if (enc.encrypted) {
          registerEntry({
            client: 'FlClash',
            name: metaName,
            current: false,
            explicitError: enc.message
          });
          continue;
        }
        try {
          const parsedMeta = JSON.parse(metaBuf.toString('utf8')) as Record<string, unknown>;
          const currentId = String(
            parsedMeta.currentProfileId ?? parsedMeta.currentProfileName ?? ''
          ).trim();
          const profilesArr = Array.isArray(parsedMeta.profiles) ? parsedMeta.profiles : [];
          for (const p of profilesArr) {
            if (p && typeof p === 'object') {
              const rec = p as Record<string, unknown>;
              const pid = String(rec.id ?? '').trim();
              if (pid) {
                flMetaById.set(pid, {
                  label: typeof rec.label === 'string' ? rec.label.trim() : undefined,
                  url: sanitizeHttpSubscriptionUrl(rec.url),
                  current: Boolean(currentId && pid === currentId)
                });
              }
            }
          }
        } catch {
          // Ignore non-JSON preferences
        }
      }

      for (const subDir of [path.join(flDir, 'profiles'), flDir]) {
        for (const fp of safeListFilesInDir(subDir)) {
          const resolved = path.resolve(fp);
          if (flVisited.has(resolved) || !isSafePathInsideRoot(flDir, resolved)) {
            continue;
          }
          const ext = path.extname(fp).toLowerCase();
          if (
            ext !== '.yaml' &&
            ext !== '.yml' &&
            ext !== '.flen' &&
            ext !== '.enc' &&
            ext !== '.dat' &&
            ext !== '.bin'
          ) {
            continue;
          }
          flVisited.add(resolved);
          const idStem = path.basename(fp, ext);
          const meta = flMetaById.get(idStem);
          inspectRawConfigFile({
            client: 'FlClash',
            filePath: fp,
            displayName: meta?.label || idStem,
            current: Boolean(meta?.current),
            subscriptionUrl: meta?.url,
            formatHint: 'clash-yaml'
          });
        }
      }
    }

    // 6. Clash Mi
    const clashMiDir = path.join(homeDir, 'Library', 'Application Support', 'clashmi');
    if (fs.existsSync(clashMiDir)) {
      scanIndexedClashClientDir({
        client: 'Clash Mi',
        baseDir: clashMiDir,
        indexFilenames: ['profiles.yaml', 'profile.yaml'],
        extraFallbackFiles: ['config.yaml', 'clashmi.yaml']
      });
      scanPlainClashDir('Clash Mi', clashMiDir);
    }

    // 7. Surge (macOS local Application Support & iCloud Documents)
    for (const surgeDir of [
      path.join(homeDir, 'Library', 'Application Support', 'com.nssurge.surge-mac', 'Profiles'),
      path.join(homeDir, 'Library', 'Application Support', 'com.nssurge.surge-mac'),
      path.join(
        homeDir,
        'Library',
        'Mobile Documents',
        'iCloud~com~nssurge~surge',
        'Documents'
      )
    ]) {
      for (const fp of safeListFilesInDir(surgeDir)) {
        if (path.extname(fp).toLowerCase() !== '.conf') {
          continue;
        }
        const nameNoExt = path.basename(fp, '.conf');
        inspectRawConfigFile({
          client: 'Surge',
          filePath: fp,
          displayName: nameNoExt,
          current: nameNoExt.toLowerCase() === 'default',
          formatHint: 'surge-conf'
        });
      }
    }

    // 7b. Stash (macOS local Application Support, ~/.config/stash & iCloud Documents)
    for (const stashDir of [
      path.join(homeDir, 'Library', 'Application Support', 'ws.stash.app.mac'),
      path.join(homeDir, 'Library', 'Application Support', 'Stash'),
      path.join(homeDir, '.config', 'stash'),
      path.join(
        homeDir,
        'Library',
        'Mobile Documents',
        'iCloud~ws~stash~app',
        'Documents'
      )
    ]) {
      scanPlainClashDir('Stash', stashDir);
    }

    // 8. ShadowsocksX-NG (`~/.ShadowsocksX-NG`)
    const ssxDir = path.join(homeDir, '.ShadowsocksX-NG');
    for (const fp of safeListFilesInDir(ssxDir)) {
      const ext = path.extname(fp).toLowerCase();
      if (ext !== '.json') {
        continue;
      }
      inspectRawConfigFile({
        client: 'ShadowsocksX-NG',
        filePath: fp,
        displayName: path.basename(fp, ext),
        current: path.basename(fp).toLowerCase() === 'user-config.json',
        formatHint: 'ssxng-json'
      });
    }

    // 9. Proprietary Encrypted Clients (SakuraCat, Vortex) — never attempt decryption, emit Chinese migration guide
    const proprietaryEncryptedClientChecks: Array<{
      client: string;
      dirs: string[];
      error: string;
    }> = [
      {
        client: 'SakuraCat',
        dirs: [
          path.join(homeDir, 'Library', 'Application Support', 'SakuraCat'),
          path.join(homeDir, 'Library', 'Application Support', 'com.sakuracat.app'),
          path.join(homeDir, '.config', 'sakuracat')
        ],
        error:
          '检测到 SakuraCat 客户端：该软件采用私有加密格式存储节点，不支持直接读取本地文件。请复制原始机场订阅链接或导出明文 Clash/Mihomo YAML 导入。'
      },
      {
        client: 'Vortex',
        dirs: [
          path.join(homeDir, '.config', 'com.vortex.helper'),
          path.join(homeDir, 'Library', 'Application Support', 'com.vortex.helper'),
          path.join(homeDir, 'Library', 'Application Support', 'Vortex')
        ],
        error:
          '检测到 Vortex 客户端：该软件采用私有加密格式存储配置，不支持直接读取本地文件。请导出明文 Clash/Mihomo YAML 配置或使用原始订阅链接导入。'
      }
    ];

    for (const check of proprietaryEncryptedClientChecks) {
      const detected = check.dirs.some((d) => {
        try {
          return fs.existsSync(d) && fs.lstatSync(d).isDirectory();
        } catch {
          return false;
        }
      });
      if (detected) {
        registerEntry({
          client: check.client,
          name: `${check.client} 本地加密存储`,
          current: false,
          explicitError: check.error
        });
      }
    }

    // Sort: current active configs with nodes first, then usable configs, then warnings/encrypted notices
    results.sort((a, b) => {
      const aUsable = !a.error && a.nodeCount > 0 ? 1 : 0;
      const bUsable = !b.error && b.nodeCount > 0 ? 1 : 0;
      if (aUsable !== bUsable) {
        return bUsable - aUsable;
      }
      if (a.current !== b.current) {
        return a.current ? -1 : 1;
      }
      return a.client.localeCompare(b.client) || a.name.localeCompare(b.name);
    });

    // Store bounded scan session in main-process memory
    this.sessions.set(sessionHandleId, entriesMap);
    this.sessionOrder.push(sessionHandleId);
    while (this.sessionOrder.length > MAX_RETAINED_SCAN_SESSIONS) {
      const oldest = this.sessionOrder.shift();
      if (oldest) {
        this.sessions.delete(oldest);
      }
    }

    return {
      sessionHandleId,
      scannedAt,
      configs: results
    };
  }
}
