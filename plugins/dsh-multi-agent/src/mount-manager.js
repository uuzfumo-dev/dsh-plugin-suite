import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { sanitizeSegment } from './store.js';

export function normalizePathForMatch(p, platform = process.platform) {
  if (!p) return '';
  let resolved = String(p).trim();
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  try {
    if (fs.existsSync(resolved)) {
      resolved = fs.realpathSync(resolved);
    } else if (platform === process.platform) {
      // Walk up to nearest existing ancestor so non-existent subpaths inside symlinked anchors still match
      const tail = [];
      let cur = pathMod.resolve(resolved);
      while (cur) {
        if (fs.existsSync(cur)) {
          resolved = pathMod.join(fs.realpathSync(cur), ...tail);
          break;
        }
        const parent = pathMod.dirname(cur);
        if (!parent || parent === cur) break;
        tail.unshift(pathMod.basename(cur));
        cur = parent;
      }
    }
  } catch {}
  if (platform === 'win32') {
    resolved = resolved.replace(/\//g, '\\').replace(/\\+$/, '');
    return resolved.toLowerCase();
  }
  resolved = resolved.replace(/\\+/g, '/');
  if (resolved.length > 1) resolved = resolved.replace(/\/+$/, '');
  return resolved;
}

function isPathInsideDir(targetPath, parentDir, platform = process.platform) {
  const normTarget = normalizePathForMatch(targetPath, platform);
  const normParent = normalizePathForMatch(parentDir, platform);
  if (!normTarget || !normParent) return false;
  const sep = platform === 'win32' ? '\\' : '/';
  return normTarget.startsWith(normParent + sep);
}

export class MountManager {
  constructor({ store, hostRunner, workspaceRegistry = null, logger = console }) {
    this.store = store;
    this.hostRunner = hostRunner;
    this.workspaceRegistry = workspaceRegistry;
    this.logger = logger;
  }

  setWorkspaceRegistry(registry) {
    this.workspaceRegistry = registry;
  }

  _writeAnchorMarker(anchorDir, meta) {
    fs.mkdirSync(anchorDir, { recursive: true });
    const markerPath = path.join(anchorDir, '.dsh-remote-mount.json');
    fs.writeFileSync(
      markerPath,
      JSON.stringify(
        {
          managedBy: 'dsh-agent-bridge',
          note: 'Lightweight local anchor directory representing a remote SSH workspace.',
          ...meta,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  }

  _findWorkspaceByAnchor(localAnchor, workspaceId = null) {
    const reg = this.workspaceRegistry;
    if (!reg) return null;
    if (workspaceId && typeof reg.get === 'function') {
      const hit = reg.get(workspaceId);
      if (hit) return hit;
    }
    if (typeof reg.list === 'function') {
      const targetNorm = normalizePathForMatch(localAnchor);
      for (const ws of reg.list()) {
        if (normalizePathForMatch(ws.path) === targetNorm) return ws;
      }
    }
    return null;
  }

  listMountsWithStatus() {
    const mounts = this.store.getMounts();
    return mounts.map((m) => {
      const host = this.store.getHost(m.hostId);
      const ws = this._findWorkspaceByAnchor(m.localAnchor, m.workspaceId);
      return {
        ...m,
        hostName: host?.name || m.hostId,
        sshTarget: host?.sshTarget || '',
        anchorExists: fs.existsSync(m.localAnchor),
        inSidebar: Boolean(ws),
        workspaceId: ws?.id || m.workspaceId || null,
      };
    });
  }

  async addMount({ hostId, remotePath, title }) {
    const host = this.store.getHost(hostId);
    if (!host) throw new Error(`未找到主机：${hostId}`);
    if (host.type !== 'ssh') throw new Error('仅远端 SSH 主机需要挂载远端目录，本机目录请直接在工作区中打开。');

    const rawRemote = String(remotePath || '').trim();
    if (!rawRemote) throw new Error('请填写远端目录路径');

    const check = await this.hostRunner.checkRemoteDirectory({ host, remotePath: rawRemote });
    if (!check.ok) {
      throw new Error(check.error || '远端目录校验失败');
    }
    const canonicalRemote = check.canonicalPath;

    // Prevent duplicate mount of same host + same remote path
    const duplicate = this.store.getMounts().find(
      (m) => m.hostId === host.id && m.remotePath === canonicalRemote
    );
    if (duplicate) {
      // Ensure sidebar registration exists
      const reattached = await this.reattachMount(duplicate.id);
      return reattached;
    }

    const baseName = path.posix.basename(canonicalRemote) || 'root';
    const displayTitle = String(title || '').trim() || `${host.name} · ${baseName}`;
    const mountId = `mnt-${sanitizeSegment(baseName, 'dir')}-${crypto.randomBytes(3).toString('hex')}`;
    const anchorDir = this.store.getAnchorDir(host.id, mountId);

    this._writeAnchorMarker(anchorDir, {
      mountId,
      hostId: host.id,
      hostName: host.name,
      sshTarget: host.sshTarget,
      remotePath: canonicalRemote,
      title: displayTitle,
    });

    const canonicalAnchor = fs.realpathSync(anchorDir);
    let workspaceId = null;
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      const ws = await this.workspaceRegistry.create(canonicalAnchor, displayTitle);
      workspaceId = ws?.id || null;
    }

    const record = this.store.addMountRecord({
      id: mountId,
      hostId: host.id,
      title: displayTitle,
      remotePath: canonicalRemote,
      localAnchor: canonicalAnchor,
      workspaceId,
      createdAt: new Date().toISOString(),
    });

    return {
      ...record,
      hostName: host.name,
      sshTarget: host.sshTarget,
      anchorExists: true,
      inSidebar: Boolean(workspaceId),
    };
  }

  async reattachMount(mountId) {
    const mount = this.store.getMount(mountId);
    if (!mount) throw new Error(`未找到挂载记录：${mountId}`);
    const host = this.store.getHost(mount.hostId);

    this._writeAnchorMarker(mount.localAnchor, {
      mountId: mount.id,
      hostId: mount.hostId,
      hostName: host?.name || mount.hostId,
      sshTarget: host?.sshTarget || '',
      remotePath: mount.remotePath,
      title: mount.title,
    });

    const canonicalAnchor = fs.realpathSync(mount.localAnchor);
    let workspaceId = mount.workspaceId;
    if (this.workspaceRegistry && typeof this.workspaceRegistry.create === 'function') {
      const ws = await this.workspaceRegistry.create(canonicalAnchor, mount.title);
      workspaceId = ws?.id || workspaceId;
      this.store.updateMountRecord(mount.id, { localAnchor: canonicalAnchor, workspaceId });
    }

    return {
      ...mount,
      localAnchor: canonicalAnchor,
      workspaceId,
      hostName: host?.name || mount.hostId,
      sshTarget: host?.sshTarget || '',
      anchorExists: true,
      inSidebar: Boolean(this._findWorkspaceByAnchor(canonicalAnchor, workspaceId)),
    };
  }

  async removeMount(mountId, { deleteWorkspace = true } = {}) {
    const mount = this.store.getMount(mountId);
    if (!mount) return { ok: false, error: `未找到挂载记录：${mountId}` };

    if (deleteWorkspace) {
      const registry = this.workspaceRegistry;
      if (!registry && mount.workspaceId) throw new Error('工作区注册服务不可用，无法卸载挂载。');
      const ws = this._findWorkspaceByAnchor(mount.localAnchor, mount.workspaceId);
      const canLookUp = typeof registry?.get === 'function' || typeof registry?.list === 'function';
      const workspaceId = ws?.id || (!canLookUp && mount.workspaceId);
      if (workspaceId && (typeof registry?.delete !== 'function' || await registry.delete(workspaceId) === false)) {
        throw new Error(`无法注销侧栏工作区：${workspaceId}`);
      }
    }

    const anchorWarning = this._removeManagedAnchor(mount);
    this.store.removeMountRecord(mountId);
    return { ok: true, id: mountId, ...(anchorWarning && { warning: anchorWarning }) };
  }

  _removeManagedAnchor(mount) {
    const anchor = mount.localAnchor;
    const stat = fs.lstatSync(anchor, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory() || !isPathInsideDir(anchor, this.store.anchorsRoot)) {
      return '保留本地锚点：路径不是受管目录。';
    }
    const markerName = '.dsh-remote-mount.json';
    const entries = fs.readdirSync(anchor);
    if (entries.some((entry) => entry !== markerName)) {
      return '保留本地锚点：目录中含有用户文件。';
    }
    const marker = path.join(anchor, markerName);
    if (!fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile()) {
      return '保留本地锚点：缺少有效的受管标记。';
    }
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(marker, 'utf8'));
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
    if (meta?.managedBy !== 'dsh-agent-bridge' || (meta.mountId && meta.mountId !== mount.id)) {
      return '保留本地锚点：受管标记与当前挂载不匹配。';
    }
    fs.unlinkSync(marker);
    try {
      fs.rmdirSync(anchor);
    } catch (err) {
      if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') {
        return '保留本地锚点：目录中含有用户文件。';
      }
      throw err;
    }
    return null;
  }

  async removeMountsForHost(hostId) {
    const mounts = this.store.getMounts().filter((m) => m.hostId === hostId);
    for (const m of mounts) {
      await this.removeMount(m.id);
    }
    return mounts.length;
  }

  /**
   * Resolve which host & effective cwd should handle a DSH session cwd.
   * Longest localAnchor match wins for remote mounts; otherwise routes to local host.
   */
  resolveRouteForCwd(rawCwd, { platform = process.platform, existsSync = fs.existsSync } = {}) {
    const sep = platform === 'win32' ? '\\' : '/';
    const normCwd = normalizePathForMatch(rawCwd, platform);

    if (normCwd) {
      const sortedMounts = [...this.store.getMounts()]
        .map((m) => ({ mount: m, normAnchor: normalizePathForMatch(m.localAnchor, platform) }))
        .filter((x) => Boolean(x.normAnchor))
        .sort((a, b) => b.normAnchor.length - a.normAnchor.length);

      for (const { mount, normAnchor } of sortedMounts) {
        const isExact = normCwd === normAnchor;
        const isNested = normCwd.startsWith(normAnchor + sep);
        if (!isExact && !isNested) continue;

        const host = this.store.getHost(mount.hostId);
        if (!host) {
          return {
            ok: false,
            code: 'HOST_NOT_FOUND',
            reason: `远端工作区「${mount.title || mount.id}」绑定的主机（${mount.hostId}）已不存在，已拦截降级到本机执行。`,
          };
        }

        if (isExact) {
          return {
            ok: true,
            isRemote: true,
            host,
            hostId: host.id,
            label: host.name,
            mount,
            cwd: mount.remotePath,
          };
        }

        if (isNested) {
          const cleanRaw = platform === 'win32'
            ? String(rawCwd).replace(/\//g, '\\').replace(/\\+$/, '')
            : String(rawCwd).replace(/\\+/g, '/').replace(/\/+$/, '');
          const cleanAnchor = platform === 'win32'
            ? String(mount.localAnchor).replace(/\//g, '\\').replace(/\\+$/, '')
            : String(mount.localAnchor).replace(/\\+/g, '/').replace(/\/+$/, '');
          // Derive relative path using normalized length if realpath shifted prefix length
          const relRaw = cleanRaw.length > cleanAnchor.length &&
            cleanRaw.slice(0, cleanAnchor.length).toLowerCase() === cleanAnchor.toLowerCase()
            ? cleanRaw.slice(cleanAnchor.length + 1)
            : normCwd.slice(normAnchor.length + 1);
          const relPosix = relRaw.replace(/\\/g, '/').replace(/^\/+/, '');
          const joined = mount.remotePath === '/' ? `/${relPosix}` : `${mount.remotePath}/${relPosix}`;
          return {
            ok: true,
            isRemote: true,
            host,
            hostId: host.id,
            label: host.name,
            mount,
            cwd: joined,
          };
        }
      }

      // Fail-closed guard: never silently fall back to local execution if `rawCwd`
      // is inside our managed remote anchors root or carries a remote mount marker.
      const normAnchorsRoot = normalizePathForMatch(this.store.anchorsRoot, platform);
      const insideAnchors = Boolean(
        normAnchorsRoot &&
        (normCwd === normAnchorsRoot || normCwd.startsWith(normAnchorsRoot + sep))
      );
      let hasRemoteMarker = false;
      if (!insideAnchors && rawCwd) {
        try {
          const pathMod = platform === 'win32' ? path.win32 : path.posix;
          let probeDir = String(rawCwd).trim();
          for (let depth = 0; depth < 12 && probeDir; depth++) {
            const markerPath = pathMod.join(probeDir, '.dsh-remote-mount.json');
            if (existsSync(markerPath)) {
              hasRemoteMarker = true;
              break;
            }
            const parent = pathMod.dirname(probeDir);
            if (!parent || parent === probeDir) break;
            probeDir = parent;
          }
        } catch {}
      }
      if (insideAnchors || hasRemoteMarker) {
        return {
          ok: false,
          code: 'REMOTE_MOUNT_ORPHANED',
          reason: `目录「${rawCwd}」属于已卸载或失效的远端工作区锚点，已阻止静默回退到本机执行；请重新挂载远端目录或切换工作区。`,
        };
      }
    }

    const localHost = this.store.getLocalHost();
    if (rawCwd) {
      if (existsSync(rawCwd)) {
        return {
          ok: true,
          isRemote: false,
          host: localHost,
          hostId: localHost.id,
          label: localHost.name,
          mount: null,
          cwd: rawCwd,
        };
      }
      return {
        ok: false,
        code: 'INVALID_DIRECTORY',
        reason: `工作区目录「${rawCwd}」在 ${localHost.name} 上不存在，已拦截执行。`,
      };
    }

    return {
      ok: true,
      isRemote: false,
      host: localHost,
      hostId: localHost.id,
      label: localHost.name,
      mount: null,
      cwd: os.homedir(),
    };
  }
}
