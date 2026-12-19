import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface KeychainSecretStoreOptions {
  /**
   * Keychain generic-password service namespace.
   * Defaults to 'com.gulugulu.cage.proxy' in production, and an isolated service name in tests.
   */
  serviceName?: string;
  /**
   * Optional isolated macOS .keychain-db file path (used by automated verification / CI / --keychain-path
   * so tests never pollute the user's login.keychain-db and work cleanly in non-GUI sessions).
   */
  isolatedKeychainPath?: string;
}

const SECURITY_BIN = '/usr/bin/security';
const HEX_PAYLOAD_PREFIX = 'guluhex:';

export const KEYCHAIN_INTERACTION_NOT_ALLOWED_CODE = -25308;

export function sanitizeKeychainStderr(stderr: string): string {
  return (stderr ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' | ');
}

export function isKeychainInteractionNotAllowedError(
  rawMessageOrStderr: string,
  exitCode?: number | null
): boolean {
  const lower = (rawMessageOrStderr ?? '').toLowerCase();
  return (
    exitCode === 36 ||
    lower.includes('-25308') ||
    lower.includes('user interaction is not allowed') ||
    lower.includes('errsecinteractionnotallowed') ||
    lower.includes('interaction is not allowed')
  );
}

/**
 * Translates raw `/usr/bin/security` errors — especially macOS Keychain lock error `-25308`
 * (`errSecInteractionNotAllowed: User interaction is not allowed`) — into actionable Chinese guidance.
 */
export function translateKeychainError(
  actionLabel: string,
  rawStderr: string,
  exitCode?: number | null
): string {
  if (isKeychainInteractionNotAllowedError(rawStderr, exitCode)) {
    return (
      `macOS 钥匙串当前处于已锁定或禁止交互状态（错误码 -25308：User interaction is not allowed），` +
      `无法${actionLabel}。请先打开系统「钥匙串访问（Keychain Access）」解锁“登录（login）”钥匙串，` +
      `或在终端执行 \`security unlock-keychain ~/Library/Keychains/login.keychain-db\` 解锁后重试。`
    );
  }
  const sanitized = sanitizeKeychainStderr(rawStderr);
  const codePart =
    exitCode !== undefined && exitCode !== null ? ` (code=${String(exitCode)})` : '';
  return `macOS Keychain ${actionLabel}失败${codePart}: ${sanitized || '未知钥匙串错误'}`;
}

function escapeSecurityInteractiveArg(value: string): string {
  // Only safe ASCII tokens (paths, service names, hex strings, account IDs) are formatted here;
  // secrets are pre-encoded to lowercase hex so they never contain quotes, spaces, or newlines.
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export class KeychainSecretStore {
  public readonly serviceName: string;
  public readonly isolatedKeychainPath: string | null;
  private isolatedKeychainPassphrase: string | null = null;
  private initialized = false;

  constructor(options: KeychainSecretStoreOptions = {}) {
    this.serviceName = options.serviceName?.trim() || 'com.gulugulu.cage.proxy';
    this.isolatedKeychainPath = options.isolatedKeychainPath
      ? path.resolve(options.isolatedKeychainPath)
      : null;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (!this.isolatedKeychainPath) {
      this.initialized = true;
      return;
    }

    const parentDir = path.dirname(this.isolatedKeychainPath);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(parentDir, 0o700);

    if (!this.isolatedKeychainPassphrase) {
      this.isolatedKeychainPassphrase =
        process.env.GULUGULU_KEYCHAIN_PASSPHRASE?.trim() ||
        crypto.randomBytes(24).toString('hex');
    }

    if (!fs.existsSync(this.isolatedKeychainPath)) {
      const kcArg = escapeSecurityInteractiveArg(this.isolatedKeychainPath);
      const pwArg = escapeSecurityInteractiveArg(this.isolatedKeychainPassphrase);
      const commands = [
        `create-keychain -p ${pwArg} ${kcArg}`,
        `set-keychain-settings ${kcArg}`,
        `unlock-keychain -p ${pwArg} ${kcArg}`
      ].join('\n') + '\n';
      await this.runSecurityInteractive(commands, 'initialize isolated macOS Keychain');
    } else {
      const kcArg = escapeSecurityInteractiveArg(this.isolatedKeychainPath);
      const pwArg = escapeSecurityInteractiveArg(this.isolatedKeychainPassphrase);
      await this.runSecurityInteractive(
        `unlock-keychain -p ${pwArg} ${kcArg}\n`,
        'unlock isolated macOS Keychain'
      );
    }

    this.initialized = true;
  }

  /**
   * Stores or updates a proxy password for `cageId` inside macOS Keychain (`class = "genp"`).
   * Uses `security -i` stdin mode + hex payload encoding so the secret never appears in `ps` argv
   * and arbitrary special characters / quotes / symbols / Unicode round-trip losslessly.
   */
  public async setProxyPassword(cageId: string, password: string): Promise<void> {
    const account = this.normalizeAccount(cageId);
    if (!password) {
      await this.deleteProxyPassword(account);
      return;
    }

    await this.ensureInitialized();

    const encodedSecret = HEX_PAYLOAD_PREFIX + Buffer.from(password, 'utf8').toString('hex');
    const parts = [
      'add-generic-password',
      '-U',
      '-s',
      escapeSecurityInteractiveArg(this.serviceName),
      '-a',
      escapeSecurityInteractiveArg(account),
      '-l',
      escapeSecurityInteractiveArg(`Gulugulu Cage Proxy (${account})`),
      '-w',
      escapeSecurityInteractiveArg(encodedSecret)
    ];
    if (this.isolatedKeychainPath) {
      parts.push(escapeSecurityInteractiveArg(this.isolatedKeychainPath));
    }

    await this.runSecurityInteractive(
      `${parts.join(' ')}\n`,
      `store Keychain generic-password for cage '${account}'`
    );
  }

  /**
   * Reads the proxy password for `cageId` from macOS Keychain, or returns `null` if not found.
   */
  public async getProxyPassword(cageId: string): Promise<string | null> {
    const account = this.normalizeAccount(cageId);
    await this.ensureInitialized();

    const args = ['find-generic-password', '-s', this.serviceName, '-a', account, '-w'];
    if (this.isolatedKeychainPath) {
      args.push(this.isolatedKeychainPath);
    }

    const res = await this.execSecurityArgs(args);
    if (res.exitCode !== 0) {
      // Exit code 44 = errSecItemNotFound in /usr/bin/security
      if (
        res.exitCode === 44 ||
        res.stderr.includes('could not be found') ||
        res.stderr.includes('SecKeychainSearchCopyNext')
      ) {
        return null;
      }
      throw new Error(
        translateKeychainError(`读取笼子 '${account}' 的代理密钥`, res.stderr, res.exitCode)
      );
    }

    const raw = res.stdout.trim();
    if (!raw) {
      return null;
    }
    if (raw.startsWith(HEX_PAYLOAD_PREFIX)) {
      const hex = raw.slice(HEX_PAYLOAD_PREFIX.length);
      return Buffer.from(hex, 'hex').toString('utf8');
    }
    return raw;
  }

  public async hasProxyPassword(cageId: string): Promise<boolean> {
    const account = this.normalizeAccount(cageId);
    await this.ensureInitialized();

    // Note: omit `-w` / `-g` so we verify item existence in Keychain metadata without outputting secret data.
    const args = ['find-generic-password', '-s', this.serviceName, '-a', account];
    if (this.isolatedKeychainPath) {
      args.push(this.isolatedKeychainPath);
    }

    const res = await this.execSecurityArgs(args);
    return res.exitCode === 0;
  }

  /**
   * Deletes the Keychain generic-password entry for `cageId`. Idempotent if entry does not exist.
   */
  public async deleteProxyPassword(cageId: string): Promise<boolean> {
    const account = this.normalizeAccount(cageId);
    if (this.isolatedKeychainPath && !fs.existsSync(this.isolatedKeychainPath)) {
      return false;
    }
    await this.ensureInitialized();

    const args = ['delete-generic-password', '-s', this.serviceName, '-a', account];
    if (this.isolatedKeychainPath) {
      args.push(this.isolatedKeychainPath);
    }

    const res = await this.execSecurityArgs(args);
    if (res.exitCode === 0) {
      return true;
    }
    if (
      res.exitCode === 44 ||
      res.stderr.includes('could not be found') ||
      res.stderr.includes('SecKeychainSearchCopyNext')
    ) {
      return false;
    }
    throw new Error(
      translateKeychainError(`删除笼子 '${account}' 的代理密钥`, res.stderr, res.exitCode)
    );
  }

  public relayAccountForCage(cageId: string): string {
    return `cage:${this.normalizeAccount(cageId)}:relay`;
  }

  public async setRelayProxyPassword(cageId: string, password: string): Promise<void> {
    await this.setProxyPassword(this.relayAccountForCage(cageId), password);
  }

  public async getRelayProxyPassword(cageId: string): Promise<string | null> {
    return this.getProxyPassword(this.relayAccountForCage(cageId));
  }

  public async hasRelayProxyPassword(cageId: string): Promise<boolean> {
    return this.hasProxyPassword(this.relayAccountForCage(cageId));
  }

  public async deleteRelayProxyPassword(cageId: string): Promise<boolean> {
    return this.deleteProxyPassword(this.relayAccountForCage(cageId));
  }

  public syncPassphraseAccount(): string {
    return '__gulugulu_cage_sync_passphrase__';
  }

  public async setSyncPassphrase(passphrase: string): Promise<void> {
    await this.setProxyPassword(this.syncPassphraseAccount(), passphrase);
  }

  public async getSyncPassphrase(): Promise<string | null> {
    return this.getProxyPassword(this.syncPassphraseAccount());
  }

  public async hasSyncPassphrase(): Promise<boolean> {
    return this.hasProxyPassword(this.syncPassphraseAccount());
  }

  public async deleteSyncPassphrase(): Promise<boolean> {
    return this.deleteProxyPassword(this.syncPassphraseAccount());
  }

  /**
   * Removes an isolated test `.keychain-db` if one was created for ephemeral verification.
   */
  public async destroyIsolatedKeychain(): Promise<void> {
    if (!this.isolatedKeychainPath) {
      return;
    }
    if (fs.existsSync(this.isolatedKeychainPath)) {
      await this.execSecurityArgs(['delete-keychain', this.isolatedKeychainPath]);
    }
    const parentDir = path.dirname(this.isolatedKeychainPath);
    try {
      if (fs.existsSync(this.isolatedKeychainPath)) {
        fs.rmSync(this.isolatedKeychainPath, { force: true });
      }
      if (parentDir.startsWith('/tmp/gulugulu-') && fs.existsSync(parentDir)) {
        fs.rmSync(parentDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
    this.initialized = false;
  }

  private normalizeAccount(cageId: string): string {
    const clean = cageId.trim();
    if (!clean || /[\r\n\0]/.test(clean)) {
      throw new Error('Invalid cage profile ID for Keychain account');
    }
    return clean;
  }

  private sanitizeStderr(stderr: string): string {
    return sanitizeKeychainStderr(stderr);
  }

  private runSecurityInteractive(stdinCommands: string, actionLabel: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(SECURITY_BIN, ['-i'], {
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', () => {
        // Drain stdout
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.once('error', (err) => {
        reject(new Error(`Failed spawning ${SECURITY_BIN} to ${actionLabel}: ${err.message}`));
      });
      child.once('close', (code) => {
        // Note: `security -i` returns 0 on EOF even if a subcommand emitted an error to stderr,
        // so check both exit code and `security:` error prefix on stderr!
        if (code !== 0 || /security:\s+Sec/i.test(stderr)) {
          reject(new Error(translateKeychainError(actionLabel, stderr, code)));
          return;
        }
        resolve();
      });

      child.stdin.write(stdinCommands, 'utf8');
      child.stdin.end();
    });
  }

  private execSecurityArgs(
    args: string[]
  ): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(SECURITY_BIN, args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.once('error', (err) => {
        reject(new Error(`Failed running ${SECURITY_BIN}: ${err.message}`));
      });
      child.once('close', (exitCode) => {
        resolve({ exitCode, stdout, stderr });
      });
    });
  }
}
