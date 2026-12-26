/**
 * Hardware output from the server.
 *
 * Network printers (receipt and label printers with an Ethernet or Wi-Fi port,
 * listening on TCP 9100) can be driven straight from the server. This lets a
 * plain browser till print silently with no driver. USB printers are driven by
 * the desktop till app instead (apps/terminal).
 */
import { Body, Controller, Get, HttpCode, Injectable, Logger, Module, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import * as net from 'net';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  drawerKickBytes,
  LabelItem,
  labelsToHtml,
  labelsToTspl,
  labelsToZpl,
  receiptToEscPos,
  TerminalPrinterConfig,
} from '@pos/shared';
import { DbService, schema } from '../../db/client';
import { CurrentUser, Perm, RequestUser } from '../../common/auth';
import { SettingsService } from '../../common/services';
import { BusinessError } from '../../common/errors';
import { ZodPipe } from '../../common/zod';
import { SalesModule } from '../sales/sales.module';
import { SalesService } from '../sales/sales.service';
import { SystemModule, SystemService } from '../system/system.module';

@Injectable()
export class PrinterService {
  private log = new Logger('Printer');

  /** Sends raw bytes to a network printer (usually port 9100). */
  sendRaw(host: string, port: number, data: Uint8Array | string, timeoutMs = 8000): Promise<void> {
    if (!/^[a-zA-Z0-9.-]{1,100}$/.test(host)) return Promise.reject(new BusinessError('Invalid printer address'));
    return new Promise((resolve, reject) => {
      const sock = new net.Socket();
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        sock.destroy();
        if (err) {
          this.log.warn(`Print to ${host}:${port} failed: ${err.message}`);
          reject(new BusinessError(`Printer ${host} is not reachable (${err.message})`, 502));
        } else resolve();
      };
      sock.setTimeout(timeoutMs, () => finish(new Error('timeout')));
      sock.once('error', finish);
      sock.connect(port, host, () => {
        sock.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data), (err) => {
          if (err) return finish(err);
          sock.end(() => finish());
        });
      });
    });
  }

  async toPrinter(p: TerminalPrinterConfig | undefined, data: Uint8Array | string) {
    if (!p || p.mode !== 'network' || !p.host) throw new BusinessError('This till has no network printer. Print from the till app instead.');
    await this.sendRaw(p.host, p.port ?? 9100, data);
  }
}

const zLabelReq = z.object({
  items: z.array(z.object({ productId: z.string().uuid(), copies: z.coerce.number().int().min(1).max(500).default(1), date: z.string().max(20).optional() })).min(1).max(2000),
  template: z.enum(['product', 'shelf']).default('product'),
  format: z.enum(['zpl', 'tspl', 'html', 'html-sheet']).optional(),
  branchId: z.string().uuid().optional(),
});
type LabelReq = z.infer<typeof zLabelReq>;

@Injectable()
export class LabelService {
  constructor(
    private dbs: DbService,
    private settings: SettingsService,
  ) {}

  async items(req: LabelReq): Promise<LabelItem[]> {
    const ids = [...new Set(req.items.map((i) => i.productId))];
    const products = await this.dbs.db.select().from(schema.product).where(inArray(schema.product.id, ids));
    const barcodes = await this.dbs.db.select().from(schema.productBarcode).where(inArray(schema.productBarcode.productId, ids));
    const prices = req.branchId
      ? await this.dbs.db.select().from(schema.branchPrice).where(inArray(schema.branchPrice.productId, ids))
      : [];
    const pmap = new Map(products.map((p) => [p.id, p]));
    return req.items.map((i) => {
      const p = pmap.get(i.productId);
      if (!p) throw new NotFoundException('Product not found');
      const bc = barcodes.find((b) => b.productId === p.id && !b.deletedAt && Number(b.packQty) === 1)?.barcode ?? p.sku;
      const bp = prices.find((x) => x.productId === p.id && x.branchId === req.branchId);
      return {
        name: p.name,
        barcode: bc,
        price: bp ? Number(bp.sellPrice) : Number(p.sellPrice),
        mrp: p.mrp === null ? null : Number(p.mrp),
        unit: p.isWeighed ? p.unit : undefined,
        date: i.date,
        copies: i.copies,
      };
    });
  }

  async render(req: LabelReq, defaultFormat: 'zpl' | 'tspl' | 'html' = 'html') {
    const s = await this.settings.get();
    const tpl = req.template === 'shelf' ? s.labels.shelf : s.labels.product;
    const items = await this.items(req);
    const format = req.format ?? defaultFormat;
    if (format === 'zpl') return { format, content: labelsToZpl(items, tpl, s.brand.shopName) };
    if (format === 'tspl') return { format, content: labelsToTspl(items, tpl, s.brand.shopName) };
    return { format, content: labelsToHtml(items, tpl, s.brand.shopName, format === 'html-sheet') };
  }
}

@Controller()
export class DevicesController {
  constructor(
    private printer: PrinterService,
    private labels: LabelService,
    private sales: SalesService,
    private system: SystemService,
    private dbs: DbService,
  ) {}

  private async hw(user: RequestUser) {
    if (!user.terminalId) throw new BusinessError('Not a paired till');
    return (await this.system.terminal(user.terminalId)).hardware;
  }

  @Post('devices/print-receipt/:saleId')
  @Perm('sales:create', 'sales:reprint')
  @HttpCode(200)
  async printReceipt(
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Body(new ZodPipe(z.object({ copy: z.boolean().optional(), openDrawer: z.boolean().optional() }))) b: { copy?: boolean; openDrawer?: boolean },
    @CurrentUser() u: RequestUser,
  ) {
    const hw = await this.hw(u);
    if ((await this.sales.get(saleId)).branchId !== u.terminalBranchId) throw new BusinessError('This bill belongs to another branch', 403);
    const data = await this.sales.receipt(saleId, !!b.copy);
    data.paperWidth = hw.receiptPrinter.paperWidth ?? data.paperWidth;
    await this.printer.toPrinter(hw.receiptPrinter, receiptToEscPos(data, { openDrawer: !!b.openDrawer && hw.cashDrawer.enabled }));
    return { ok: true };
  }

  @Post('devices/print-return/:returnId')
  @Perm('returns:create', 'returns:view')
  @HttpCode(200)
  async printReturn(@Param('returnId', ParseUUIDPipe) id: string, @Body() b: { openDrawer?: boolean }, @CurrentUser() u: RequestUser) {
    const hw = await this.hw(u);
    if ((await this.sales.getReturn(id)).branchId !== u.terminalBranchId) throw new BusinessError('This return belongs to another branch', 403);
    const data = await this.sales.returnReceipt(id);
    await this.printer.toPrinter(hw.receiptPrinter, receiptToEscPos(data, { openDrawer: !!b?.openDrawer && hw.cashDrawer.enabled }));
    return { ok: true };
  }

  @Post('devices/kick-drawer')
  @Perm('sales:create', 'cash:pay_in_out')
  @HttpCode(200)
  async kick(@CurrentUser() u: RequestUser) {
    const hw = await this.hw(u);
    if (!hw.cashDrawer.enabled) throw new BusinessError('No cash drawer set up for this till');
    await this.printer.toPrinter(hw.receiptPrinter, drawerKickBytes());
    return { ok: true };
  }

  @Post('devices/test-print')
  @Perm('system:devices')
  @HttpCode(200)
  async test(
    @Body(new ZodPipe(z.object({ host: z.string(), port: z.coerce.number().int().default(9100), language: z.enum(['escpos', 'zpl', 'tspl']).default('escpos') })))
    b: { host: string; port: number; language: 'escpos' | 'zpl' | 'tspl' },
  ) {
    const payload =
      b.language === 'zpl'
        ? '^XA^FO30,30^A0N,40,40^FDPrinter test OK^FS^XZ'
        : b.language === 'tspl'
          ? 'SIZE 50 mm,25 mm\r\nCLS\r\nTEXT 20,20,"3",0,1,1,"Printer test OK"\r\nPRINT 1\r\n'
          : receiptToEscPos({ shopName: 'Printer test', number: 'TEST', date: new Date(), lines: [], subtotal: 0, discountTotal: 0, taxTotal: 0, total: 0, payments: [], change: 0, showBarcode: false });
    await this.printer.sendRaw(b.host, b.port, payload);
    return { ok: true };
  }

  @Post('labels/render')
  @Perm('labels:print', 'labels:view')
  @HttpCode(200)
  render(@Body(new ZodPipe(zLabelReq)) b: LabelReq, @CurrentUser() u: RequestUser) {
    return this.labels.render({ ...b, branchId: b.branchId ?? u.terminalBranchId ?? u.branchId ?? undefined });
  }

  /** Prints on this till's network label printer. */
  @Post('labels/print')
  @Perm('labels:print')
  @HttpCode(200)
  async printLabels(@Body(new ZodPipe(zLabelReq)) b: LabelReq, @CurrentUser() u: RequestUser) {
    const hw = await this.hw(u);
    const lang = hw.labelPrinter.language === 'zpl' ? 'zpl' : 'tspl';
    const out = await this.labels.render({ ...b, format: lang, branchId: u.terminalBranchId ?? undefined });
    await this.printer.toPrinter(hw.labelPrinter, out.content);
    return { ok: true, labels: b.items.reduce((a, i) => a + i.copies, 0) };
  }

  /** Label list for everything received on a GRN, one label per unit. */
  @Get('labels/from-grn/:id')
  @Perm('labels:print')
  async fromGrn(@Param('id', ParseUUIDPipe) id: string) {
    const lines = await this.dbs.db.select().from(schema.goodsReceiptLine).where(eq(schema.goodsReceiptLine.receiptId, id));
    return lines.map((l) => ({ productId: l.productId, copies: Math.max(1, Math.round(Number(l.qty) + Number(l.freeQty))) }));
  }
}

@Module({ imports: [SalesModule, SystemModule], controllers: [DevicesController], providers: [PrinterService, LabelService] })
export class DevicesModule {}
