import { BadRequestException } from '@nestjs/common';
import {
  IsInt,
  IsString,
  IsUUID,
  Length,
  Min,
  Max,
  ValidateIf,
  validateSync,
} from 'class-validator';
import { Type, plainToInstance } from 'class-transformer';
import { parse } from 'csv-parse/sync';

export class Page {
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 100;
  @ValidateIf((_, v) => v !== undefined) @IsUUID() cursor?: string;
  @ValidateIf((_, v) => v !== undefined) @IsString() @Length(1, 160) q?: string;
}
export function pageArgs({ limit, cursor }: Page, organisationId: string) {
  return {
    take: limit,
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    ...(cursor
      ? {
          cursor: { organisationId_id: { organisationId, id: cursor } },
          skip: 1,
        }
      : {}),
  };
}
export function search(q: string) {
  return {
    contains: q.replace(/[\\%_]/g, '\\$&'),
    mode: 'insensitive' as const,
  };
}
export class Csv {
  @IsString() @Length(1, 80000) csv!: string;
}
export function records<T extends object>(
  input: Csv,
  columns: string[],
  dto: new () => T,
): T[] {
  let rows: string[][];
  try {
    rows = parse(input.csv, { bom: true, skip_empty_lines: true, trim: true });
  } catch {
    throw new BadRequestException('Invalid CSV');
  }
  const header = rows.shift();
  if (
    !header ||
    header.length !== columns.length ||
    header.some((v, i) => v !== columns[i]) ||
    !rows.length ||
    rows.length > 100
  )
    throw new BadRequestException(
      'Expected 1–100 rows with header ' + columns.join(','),
    );
  return rows.map((row, i) => {
    const data = plainToInstance(
      dto,
      Object.fromEntries(columns.map((key, j) => [key, row[j]])),
    );
    if (validateSync(data).length)
      throw new BadRequestException('Invalid CSV record ' + (i + 1));
    return data;
  });
}
