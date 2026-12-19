import os from 'node:os';
import path from 'node:path';

export function buildRouteOverrideEntry(route) {
  if (!route?.isOverride) return null;
  return {
    hostId: route.hostId,
    mountId: route.mount?.id || null,
    cwd: route.cwd,
    label: route.label || route.hostId,
    mountTitle: route.mount?.title || '',
    isRemote: Boolean(route.isRemote),
  };
}

export function getSessionRouteOverride({ sessionId, sessionRouteOverrides, store }) {
  const sid = String(sessionId || '');
  if (!sid) return null;
  const live = sessionRouteOverrides.get(sid);
  if (live) return live;
  try {
    const link = store?.getLink?.(sid);
    if (link?.routeOverride && link.hostId && link.cwd) {
      const host = store?.getHost?.(link.hostId);
      const mount = link.mountId ? store?.getMount?.(link.mountId) : null;
      return {
        hostId: link.hostId,
        mountId: link.mountId || null,
        cwd: link.cwd,
        label: host?.name || link.hostId,
        mountTitle: mount?.title || '',
        isRemote: host ? host.type === 'ssh' : link.hostId !== 'local',
      };
    }
  } catch {}
  return null;
}

/**
 * Resolve the effective execution route (host + cwd) for a DSH session.
 * Respects cross-host subagent / promoted-session route overrides first
 * (both live in-memory and persisted in `store.links`), falling back to
 * `mountManager.resolveRouteForCwd(rawCwd)` for standard same-host sessions.
 */
export function resolveRouteForSession({
  dshSessionId,
  rawCwd,
  sessionRouteOverrides,
  promotedSessions,
  store,
  mountManager,
}) {
  const sid = String(dshSessionId || '');
  if (sid) {
    let override = sessionRouteOverrides.get(sid) || null;
    if (!override) {
      const promo = promotedSessions.get(sid) || null;
      if (promo?.sourceRouteOverride) {
        override = promo.sourceRouteOverride;
      } else if (promo?.sourceLink?.routeOverride && promo.sourceLink.hostId && promo.sourceLink.cwd) {
        override = {
          hostId: promo.sourceLink.hostId,
          mountId: promo.sourceLink.mountId || null,
          cwd: promo.sourceLink.cwd,
          label: '',
          mountTitle: '',
          isRemote: promo.sourceLink.hostId !== 'local',
        };
      }
    }
    if (!override) {
      try {
        const link = store?.getLink?.(sid);
        if (link?.routeOverride && link.hostId && link.cwd) {
          override = {
            hostId: link.hostId,
            mountId: link.mountId || null,
            cwd: link.cwd,
            label: '',
            mountTitle: '',
            isRemote: link.hostId !== 'local',
          };
        }
      } catch {}
    }

    if (override) {
      const host = store?.getHost?.(override.hostId) || null;
      if (!host) {
        return {
          ok: false,
          code: 'HOST_NOT_FOUND',
          reason: `该跨主机对话绑定的目标主机「${override.label || override.hostId}」已不存在，请在「设置 → 外部 Agent」中检查主机配置。`,
        };
      }
      const mount = override.mountId ? (store?.getMount?.(override.mountId) || null) : null;
      return {
        ok: true,
        isRemote: host.type === 'ssh',
        isOverride: true,
        host,
        hostId: host.id,
        label: host.name || host.id,
        mount,
        cwd: override.cwd,
      };
    }
  }
  return mountManager.resolveRouteForCwd(rawCwd);
}

export function buildAvailableHostsList({
  currentHostId,
  store,
  authManager,
  spawnAvailable,
  codexEnabled,
  agEnabled,
  hasNativeModels,
}) {
  const hosts = typeof store?.getHosts === 'function' ? store.getHosts() : [store.getLocalHost()].filter(Boolean);
  const allMounts = typeof store?.getMounts === 'function' ? store.getMounts() : [];
  return hosts.map((h) => {
    const mounts = allMounts
      .filter((m) => m.hostId === h.id)
      .map((m) => ({
        mountId: m.id,
        title: m.title,
        remotePath: m.remotePath,
      }));
    return {
      hostId: h.id,
      hostName: h.name || h.id,
      type: h.type || 'local',
      ...(h.sshTarget ? { sshTarget: h.sshTarget } : {}),
      isCurrent: h.id === currentHostId,
      engines: {
        codex: Boolean(spawnAvailable && codexEnabled && authManager?.isAuthorizedForRun?.(h, 'codex')),
        antigravity: Boolean(spawnAvailable && agEnabled && authManager?.isAuthorizedForRun?.(h, 'antigravity')),
        dsh: Boolean(spawnAvailable && h.type === 'local' && hasNativeModels),
      },
      mounts,
    };
  });
}

export function resolveSpawnRoute({ parentRoute, args = {}, store, mountManager, workspaceRegistry }) {
  const rawWorkspace = String(args.workspace || args.mount || '').trim();
  const rawHost = String(args.host || args.hostId || '').trim();
  const rawCwd = String(args.cwd || '').trim();

  if (!rawWorkspace && !rawHost && !rawCwd) {
    return { ...parentRoute, isOverride: false, isCrossHost: false };
  }

  const hosts = typeof store?.getHosts === 'function' ? store.getHosts() : [store.getLocalHost()].filter(Boolean);
  const mounts = typeof store?.getMounts === 'function' ? store.getMounts() : [];

  const findMount = (query) => {
    const q = String(query || '').trim();
    if (!q) return null;
    const ql = q.toLowerCase();
    return (
      mounts.find((m) => String(m.id || '').toLowerCase() === ql) ||
      mounts.find((m) => String(m.title || '').trim().toLowerCase() === ql) ||
      mounts.find((m) => String(m.remotePath || '').trim() === q) ||
      mounts.find((m) => String(m.title || '').toLowerCase().includes(ql)) ||
      null
    );
  };

  const findHost = (query) => {
    const q = String(query || '').trim();
    if (!q) return null;
    const ql = q.toLowerCase();
    if (ql === 'local' || ql === '本机') {
      return store.getLocalHost();
    }
    return (
      hosts.find((h) => String(h.id || '').toLowerCase() === ql) ||
      hosts.find((h) => String(h.name || '').trim().toLowerCase() === ql) ||
      hosts.find((h) => String(h.sshTarget || '').trim().toLowerCase() === ql) ||
      hosts.find((h) => String(h.name || '').toLowerCase().includes(ql)) ||
      null
    );
  };

  let matchedMount = null;
  let targetHost = null;

  if (rawWorkspace) {
    const wl = rawWorkspace.toLowerCase();
    if (wl === 'local' || wl === '本机') {
      targetHost = store.getLocalHost();
    } else {
      matchedMount = findMount(rawWorkspace);
      if (matchedMount) {
        targetHost = store.getHost(matchedMount.hostId);
      } else {
        // Allow passing a host name/id in `workspace` as a convenience
        targetHost = findHost(rawWorkspace);
      }
    }
    if (!targetHost) {
      const available = [
        ...mounts.map((m) => `${m.title} (${m.id})`),
        ...hosts.map((h) => `${h.name} (${h.id})`),
      ];
      throw new Error(
        `未找到目标工作区或主机「${rawWorkspace}」。可用选项：${available.length > 0 ? available.join('、') : 'local'}`
      );
    }
  }

  if (rawHost) {
    const byHost = findHost(rawHost);
    if (!byHost) {
      const available = hosts.map((h) => `${h.name} (${h.id})`);
      throw new Error(`未找到目标主机「${rawHost}」。已配置主机：${available.join('、')}`);
    }
    if (targetHost && targetHost.id !== byHost.id) {
      throw new Error(`参数冲突：workspace「${rawWorkspace}」属于主机「${targetHost.name}」，但 host 指定了「${byHost.name}」。`);
    }
    targetHost = byHost;
  }

  // If only `cwd` was supplied without host/workspace, inspect if it matches a remote mount or local/parent host
  if (!targetHost && rawCwd) {
    const mountHit = mounts.find(
      (m) => rawCwd === m.remotePath || rawCwd.startsWith(`${String(m.remotePath || '').replace(/\/+$/, '')}/`)
    );
    if (mountHit) {
      matchedMount = mountHit;
      targetHost = store.getHost(mountHit.hostId);
    } else if (parentRoute.isRemote && rawCwd.startsWith('/')) {
      targetHost = parentRoute.host;
      matchedMount = parentRoute.mount || null;
    } else if (parentRoute.isRemote && !/^[a-zA-Z]:[\\/]/.test(rawCwd)) {
      targetHost = parentRoute.host;
      matchedMount = parentRoute.mount || null;
    } else {
      const localResolved = mountManager.resolveRouteForCwd(rawCwd);
      if (!localResolved.ok) {
        throw new Error(localResolved.reason);
      }
      const isCross = localResolved.hostId !== parentRoute.hostId || localResolved.cwd !== parentRoute.cwd;
      return { ...localResolved, isOverride: isCross, isCrossHost: localResolved.hostId !== parentRoute.hostId };
    }
  }

  if (!targetHost) {
    return { ...parentRoute, isOverride: false, isCrossHost: false };
  }

  // Remote SSH host target
  if (targetHost.type === 'ssh') {
    if (!matchedMount) {
      const hostMounts = mounts.filter((m) => m.hostId === targetHost.id);
      if (hostMounts.length > 0) {
        matchedMount = hostMounts[0];
      }
    }

    let effectiveCwd = '';
    if (rawCwd) {
      if (rawCwd.startsWith('/')) {
        effectiveCwd = path.posix.normalize(rawCwd);
      } else if (matchedMount?.remotePath) {
        effectiveCwd = path.posix.resolve(matchedMount.remotePath, rawCwd);
      } else if (parentRoute.hostId === targetHost.id && parentRoute.cwd) {
        effectiveCwd = path.posix.resolve(parentRoute.cwd, rawCwd);
      } else {
        throw new Error(
          `远端主机「${targetHost.name}」尚未挂载远端目录，无法解析相对路径「${rawCwd}」；请传入绝对路径（如 /home/user/project）或先在「设置 → 外部 Agent」挂载目录。`
        );
      }
    } else if (matchedMount?.remotePath) {
      effectiveCwd = matchedMount.remotePath;
    } else if (parentRoute.hostId === targetHost.id && parentRoute.cwd) {
      effectiveCwd = parentRoute.cwd;
    } else {
      throw new Error(
        `远端主机「${targetHost.name}」尚未挂载任何远端目录，请先在「设置 → 外部 Agent」挂载目录，或在调用时传入绝对路径 cwd。`
      );
    }

    const isCrossHost = targetHost.id !== parentRoute.hostId;
    const isOverride = isCrossHost || effectiveCwd !== parentRoute.cwd;
    return {
      ok: true,
      isRemote: true,
      isOverride,
      isCrossHost,
      host: targetHost,
      hostId: targetHost.id,
      label: targetHost.name || targetHost.id,
      mount: matchedMount || null,
      cwd: effectiveCwd,
    };
  }

  // Local host target
  let localCwd = '';
  if (rawCwd) {
    const checked = mountManager.resolveRouteForCwd(rawCwd);
    if (!checked.ok) {
      throw new Error(checked.reason);
    }
    if (checked.isRemote) {
      throw new Error(`目录「${rawCwd}」属于远端挂载锚点，而非本机目录。`);
    }
    localCwd = checked.cwd;
  } else if (!parentRoute.isRemote && parentRoute.cwd) {
    localCwd = parentRoute.cwd;
  } else {
    // Pick first non-anchor local DSH workspace if available, otherwise fall back to home dir
    const wsList = typeof workspaceRegistry?.list === 'function' ? workspaceRegistry.list() : [];
    for (const ws of wsList) {
      if (!ws?.path) continue;
      const r = mountManager.resolveRouteForCwd(ws.path);
      if (r.ok && !r.isRemote) {
        localCwd = r.cwd;
        break;
      }
    }
    if (!localCwd) {
      localCwd = os.homedir();
    }
  }

  const isCrossHost = targetHost.id !== parentRoute.hostId;
  const isOverride = isCrossHost || localCwd !== parentRoute.cwd;
  return {
    ok: true,
    isRemote: false,
    isOverride,
    isCrossHost,
    host: targetHost,
    hostId: targetHost.id,
    label: targetHost.name || 'Local',
    mount: null,
    cwd: localCwd,
  };
}
