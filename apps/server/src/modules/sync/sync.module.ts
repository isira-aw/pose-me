import { Body, Controller, Get, Headers, HttpCode, Ip, Module, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Perm, SyncAuth } from '../../common/auth';
import { ZodPipe } from '../../common/zod';
import { CustomersModule } from '../customers/customers.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SyncService, SyncWorker } from './sync.service';

@Controller('sync')
export class SyncController {
  constructor(private svc: SyncService) {}

  // ---- Called by branch servers (sync key auth) ----

  @SyncAuth()
  @Post('push')
  @HttpCode(200)
  async push(
    @Headers('x-sync-branch-code') code: string,
    @Headers('x-sync-key') key: string,
    @Ip() ip: string,
    @Body(new ZodPipe(z.object({ entity: z.string(), rows: z.array(z.record(z.unknown())).max(2000) }))) b: { entity: string; rows: Record<string, unknown>[] },
  ) {
    const branch = await this.svc.authenticateNode(code, key, ip);
    return this.svc.receivePush(branch.id, b.entity, b.rows);
  }

  @SyncAuth()
  @Get('pull')
  async pull(
    @Headers('x-sync-branch-code') code: string,
    @Headers('x-sync-key') key: string,
    @Ip() ip: string,
    @Query('entity') entity: string,
    @Query('after') after: string,
  ) {
    const branch = await this.svc.authenticateNode(code, key, ip);
    return this.svc.servePull(branch.id, entity, Number(after) || 0);
  }

  // ---- Admin ----

  @Get('status')
  @Perm('sync:view')
  status() {
    return this.svc.status();
  }

  @Post('run')
  @Perm('sync:run')
  @HttpCode(200)
  run() {
    return this.svc.runOnce();
  }

  @Get('nodes')
  @Perm('sync:view')
  nodes() {
    return this.svc.nodes();
  }

  /** Makes (or replaces) the key a branch server uses to sync. */
  @Post('nodes')
  @Perm('sync:run')
  createNode(@Body(new ZodPipe(z.object({ branchId: z.string().uuid() }))) b: { branchId: string }) {
    return this.svc.createNodeKey(b.branchId);
  }
}

@Module({ imports: [InventoryModule, CustomersModule], controllers: [SyncController], providers: [SyncService, SyncWorker], exports: [SyncService] })
export class SyncModule {}
