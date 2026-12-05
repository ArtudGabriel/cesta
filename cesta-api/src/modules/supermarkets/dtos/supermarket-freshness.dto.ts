import { ApiProperty } from '@nestjs/swagger';

// Sprint 278b (ADR 0098) — DTO de resposta pra GET /supermarkets/freshness.
// Expõe status de frescor per-slug · base pra UI home/favoritos checar que
// preços empíricos batem com cadência do cron (daily 48h / weekly 192h).
export class SupermarketFreshnessDto {
  @ApiProperty({ example: 'mercadona' })
  slug: string;

  @ApiProperty({ example: 'Mercadona' })
  name: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Timestamp ISO do price mais recente do super (lastSyncedAt MAX). null quando zero prices ativos.',
    example: '2026-12-05T06:00:00.000Z',
  })
  lastSyncedAt: string | null;

  @ApiProperty({
    description:
      'Threshold em horas pra price ser considerado stale (daily 48 · weekly 192 · unknown 48).',
    example: 48,
  })
  thresholdHours: number;

  @ApiProperty({
    description:
      'Total de prices ativos+disponíveis do super (base pro cálculo freshPct).',
    example: 4000,
  })
  totalCount: number;

  @ApiProperty({
    description:
      'Prices atualizados dentro do threshold (NOW - lastSyncedAt < thresholdHours).',
    example: 3850,
  })
  freshCount: number;

  @ApiProperty({
    description:
      'freshCount / totalCount × 100. 0-100. null quando totalCount=0.',
    example: 96.25,
    type: Number,
    nullable: true,
  })
  freshPct: number | null;

  @ApiProperty({
    description:
      'True quando lastSyncedAt > thresholdHours atrás (badge "DESACTUALIZADO" dispara no super inteiro).',
    example: false,
  })
  isStale: boolean;
}
