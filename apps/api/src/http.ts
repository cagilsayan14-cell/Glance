import { HttpException, Injectable, type PipeTransform } from "@nestjs/common";
import type { ZodType } from "zod";
import { z } from "zod";

/** Every error the UI may want to react to has a stable code. */
export const fail = (status: number, code: string, message: string, extra: object = {}): HttpException =>
  new HttpException({ code, message, ...extra }, status);

@Injectable()
export class Zod<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value ?? {});
    if (!r.success) throw fail(400, "invalid_input", z.prettifyError(r.error));
    return r.data;
  }
}
