import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

export interface BackfillCandidate {
  id: string;
  name: string;
  ean: string | null;
  sourceImageUrl: string | null;
}

export interface BackfillProductSnapshot {
  id: string;
  imageUrl: string | null;
  deletedAt: Date | null;
}

// Sprint 262 (ADR 0069): backoff threshold · produto que falhou 5 vezes
// sai da fila (precisa intervenção humana · fix adapter OR delete).
const MAX_FAIL_COUNT = 5;

@Injectable()
export class BackfillImagesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Sprint 262 (ADR 0069) — starvation fix. Prioriza:
   *   1. Produtos nunca tentados (imageAttemptedAt IS NULL) ·
   *      scan limpo pega produtos novos antes de retry falhos.
   *   2. Sort secundário: failCount ASC (menor número de falhas
   *      vem primeiro · drena curva gradual).
   *   3. Tie-break: sourceImageUrl non-null primeiro · depois
   *      EAN non-null · depois createdAt ASC.
   *
   * Exclui produtos onde failCount >= MAX_FAIL_COUNT (backoff
   * permanente até intervenção).
   */
  findCandidates(limit: number): Promise<BackfillCandidate[]> {
    return this.prisma.product.findMany({
      where: {
        imageUrl: null,
        deletedAt: null,
        imageFailCount: { lt: MAX_FAIL_COUNT },
      },
      select: { id: true, name: true, ean: true, sourceImageUrl: true },
      take: limit,
      orderBy: [
        // Nunca tentado primeiro (drena pool novo antes de retry).
        { imageAttemptedAt: { sort: 'asc', nulls: 'first' } },
        // Menos falhas antes.
        { imageFailCount: 'asc' },
        // Prioriza quem tem sourceImageUrl (R2 direct).
        { sourceImageUrl: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    });
  }

  findSnapshot(productId: string): Promise<BackfillProductSnapshot | null> {
    return this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, imageUrl: true, deletedAt: true },
    });
  }

  async updateImageUrl(productId: string, imageUrl: string): Promise<void> {
    // Sucesso: grava imageUrl, timestamp attempt, zera failCount + error.
    await this.prisma.product.update({
      where: { id: productId },
      data: {
        imageUrl,
        imageAttemptedAt: new Date(),
        imageFailCount: 0,
        imageLastError: null,
      },
    });
  }

  /**
   * Sprint 262 (ADR 0069): marca falha · incrementa failCount ·
   * grava reason curta ('404', 'timeout', 'cdn-block', 'upload-fail',
   * 'no-source') pra Boss diagnosticar via SQL.
   */
  async markAttemptFail(productId: string, reason: string): Promise<void> {
    await this.prisma.product.update({
      where: { id: productId },
      data: {
        imageAttemptedAt: new Date(),
        imageFailCount: { increment: 1 },
        imageLastError: reason.slice(0, 200),
      },
    });
  }
}
