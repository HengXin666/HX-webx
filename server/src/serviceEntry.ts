// Request body to registry entry: the one rule set shared by register, edit and run; see .agents/notes/implemented/feature/2026-10-11-services-must-be-editable.md
import { homedir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { DeployFieldError, parseDeployFields } from './deployFields.js';
import { Registry } from './registry.js';
import { ServiceError } from './serviceControl.js';
import type { RegisterRequest, RegisteredService, UpdateServiceRequest } from './types.js';

/**
 * Whole-entry replace: an omitted field resets to its default, except pinned, project and the deploy
 * fields, which keep the stored value so an older client cannot silently drop them
 */
export function buildServiceEntry(
  name: string,
  body: RegisterRequest | UpdateServiceRequest,
  prev: RegisteredService | undefined,
): RegisteredService {
  if (!name || !Registry.isValidName(name)) {
    throw new ServiceError(400, '注册名不合法：仅支持字母/数字/中划线/点，长度 1-64');
  }
  const port = Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServiceError(400, '端口必须是 1-65535 的整数');
  const path = body.path && body.path !== '/' ? `/${body.path.replace(/^\/+|\/+$/g, '')}` : undefined;
  const hp = body.healthPath?.trim();
  const healthPath = hp ? (hp.startsWith('/') ? hp : `/${hp}`) : '/';

  let deploy;
  try {
    deploy = parseDeployFields(body, prev);
  } catch (err) {
    if (err instanceof DeployFieldError) throw new ServiceError(400, err.message);
    throw err;
  }
  const project = body.project === undefined ? prev?.project : body.project.trim() || undefined;

  return {
    name,
    host: (body.host ?? '127.0.0.1').trim() || '127.0.0.1',
    port,
    protocol: body.protocol === 'https' ? 'https' : 'http',
    path,
    healthPath,
    description: body.description?.trim() || undefined,
    workdir: body.workdir?.trim() ? resolvePath(body.workdir.trim().replace(/^~(?=\/|$)/, homedir())) : undefined,
    startCommand: body.startCommand?.trim() || undefined,
    icon: body.icon?.trim() || undefined,
    project,
    pinned: typeof body.pinned === 'boolean' ? body.pinned : prev?.pinned,
    ...deploy,
    createdAt: prev?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
}
