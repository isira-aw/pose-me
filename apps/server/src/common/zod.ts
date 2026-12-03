import { BadRequestException, PipeTransform } from '@nestjs/common';
import { z, ZodSchema, ZodTypeDef } from 'zod';

/** Validates and parses a request body or query with a zod schema. */
export class ZodPipe<T> implements PipeTransform {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private schema: ZodSchema<T, ZodTypeDef, any>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      const msg = r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      throw new BadRequestException(msg);
    }
    return r.data;
  }
}

export const zId = z.string().uuid();
export const zMoney = z.coerce.number().finite().min(0).max(1e11);
export const zQty = z.coerce.number().finite().max(1e9);
export const zOptStr = z.string().trim().max(500).optional().nullable();
export const zDate = z.coerce.date();
export const zBool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

export const zPage = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
  search: z.string().trim().optional(),
  branchId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export type PageQuery = z.infer<typeof zPage>;

export function paged<T>(rows: T[], total: number, q: PageQuery) {
  return { rows, total, page: q.page, pageSize: q.pageSize };
}
