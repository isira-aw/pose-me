import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import { effectivePermissions, ALL_BRANCH_ROLES, Permission, Role } from '@pos/shared';
import { DbService, schema } from '../db/client';

export interface RequestUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  branchId: string | null;
  permissions: Set<string>;
  /** Set when the request comes from a paired till. */
  terminalId: string | null;
  terminalBranchId: string | null;
}

export interface UserTokenPayload {
  typ: 'user';
  sub: string;
}
export interface TerminalTokenPayload {
  typ: 'terminal';
  terminalId: string;
  branchId: string;
}
export interface OverrideTokenPayload {
  typ: 'override';
  approverId: string;
  permission: string;
}

const IS_PUBLIC = 'isPublic';
const PERMS = 'permissions';
const SYNC_ONLY = 'syncOnly';

/** Endpoint needs no login. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Endpoint is called by branch servers with a sync key, not by users. */
export const SyncAuth = () => SetMetadata(SYNC_ONLY, true);
/** User needs at least one of these permissions. */
export const Perm = (...perms: Permission[]) => SetMetadata(PERMS, perms);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestUser => {
  return ctx.switchToHttp().getRequest().user;
});

interface CachedUser {
  at: number;
  user: Omit<RequestUser, 'terminalId' | 'terminalBranchId'>;
}

@Injectable()
export class AuthGuard implements CanActivate {
  private cache = new Map<string, CachedUser>();
  private terminals = new Map<string, { at: number; active: boolean }>();

  constructor(
    private reflector: Reflector,
    private jwt: JwtService,
    private dbs: DbService,
  ) {}

  invalidate(userId?: string) {
    if (userId) this.cache.delete(userId);
    else this.cache.clear();
  }

  /** A till switched off in the back office loses its access within seconds. */
  private async terminalActive(id: string) {
    const hit = this.terminals.get(id);
    if (hit && Date.now() - hit.at < 15_000) return hit.active;
    const t = await this.dbs.db.query.terminal.findFirst({ where: eq(schema.terminal.id, id), columns: { isActive: true } });
    const active = !!t?.isActive;
    this.terminals.set(id, { at: Date.now(), active });
    return active;
  }

  private async loadUser(id: string) {
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < 15_000) return hit.user;
    const u = await this.dbs.db.query.user.findFirst({ where: eq(schema.user.id, id) });
    if (!u || !u.isActive) return null;
    const user = {
      id: u.id,
      username: u.username,
      fullName: u.fullName,
      role: u.role as Role,
      branchId: u.branchId,
      permissions: effectivePermissions(u),
    };
    this.cache.set(id, { at: Date.now(), user });
    return user;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SYNC_ONLY, targets)) return true; // SyncGuard handles it
    const req = ctx.switchToHttp().getRequest();

    // A paired till sends its own token with every request.
    let terminalId: string | null = null;
    let terminalBranchId: string | null = null;
    const tt = req.headers['x-terminal-token'];
    if (typeof tt === 'string' && tt) {
      try {
        const p = await this.jwt.verifyAsync<TerminalTokenPayload>(tt);
        if (p.typ === 'terminal' && (await this.terminalActive(p.terminalId))) {
          terminalId = p.terminalId;
          terminalBranchId = p.branchId;
        }
      } catch {
        /* an invalid terminal token is treated as no terminal */
      }
    }
    req.terminal = terminalId ? { id: terminalId, branchId: terminalBranchId } : null;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException('Login required');
    }
    let payload: UserTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<UserTokenPayload>(token);
    } catch {
      if (isPublic) return true;
      throw new UnauthorizedException('Session expired, please log in again');
    }
    if (payload.typ !== 'user') throw new UnauthorizedException('Invalid token');
    const user = await this.loadUser(payload.sub);
    if (!user) throw new UnauthorizedException('User is disabled');

    // A branch user cannot use a till that belongs to another branch.
    if (terminalBranchId && user.branchId && user.branchId !== terminalBranchId) {
      throw new ForbiddenException('This till belongs to another branch');
    }
    req.user = { ...user, terminalId, terminalBranchId } satisfies RequestUser;

    const perms = this.reflector.getAllAndOverride<Permission[]>(PERMS, targets);
    if (perms?.length && !perms.some((p) => user.permissions.has(p))) {
      throw new ForbiddenException(`You do not have permission for this (${perms.join(' or ')})`);
    }
    return true;
  }
}

export function seesAllBranches(user: RequestUser): boolean {
  return ALL_BRANCH_ROLES.includes(user.role) || !user.branchId;
}

/**
 * The branch a request works on. Branch users are always held to their own
 * branch; owners and accountants may pass any branch, or none for "all".
 */
export function scopeBranch(user: RequestUser, requested?: string | null): string | undefined {
  if (user.terminalBranchId) return user.terminalBranchId;
  if (!seesAllBranches(user)) return user.branchId!;
  return requested || undefined;
}

/** Like scopeBranch but a branch is required (for writes). */
export function requireBranch(user: RequestUser, requested?: string | null): string {
  const b = scopeBranch(user, requested);
  if (!b) throw new ForbiddenException('Select a branch for this action');
  return b;
}
