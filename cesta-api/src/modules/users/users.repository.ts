import { Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<User | null> {
    return this.prisma.user.findFirst({ where: { id, deletedAt: null } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findFirst({
      where: { email: email.toLowerCase(), deletedAt: null },
    });
  }

  async findByPhone(phone: string): Promise<User | null> {
    return this.prisma.user.findFirst({ where: { phone, deletedAt: null } });
  }

  async create(data: Prisma.UserCreateInput): Promise<User> {
    return this.prisma.user.create({
      data: {
        ...data,
        email: data.email ? data.email.toLowerCase() : null,
      },
    });
  }

  async update(id: string, data: Prisma.UserUpdateInput): Promise<User> {
    return this.prisma.user.update({ where: { id }, data });
  }

  async softDelete(id: string): Promise<User> {
    return this.prisma.user.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * Sprint 64: lookup ignorando deletedAt filter — worker user-cleanup
   * precisa ver users soft-deleted pra validar grace period.
   */
  async findByIdIgnoreDeleted(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /**
   * Sprint 90: lookup incluindo soft-deleted — login/reactivate precisam
   * detectar conta no grace period 30d pra retornar 409 ACCOUNT_SOFT_DELETED
   * ao invés de credenciais inválidas.
   */
  async findByEmailIncludingDeleted(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
  }

  async findByPhoneIncludingDeleted(phone: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { phone } });
  }

  /**
   * Sprint 90 GDPR reactivate: limpa deletedAt + hardDeleteScheduledAt dentro
   * da janela de 30d. Worker user-cleanup já aborta quando user.deletedAt=null
   * (ver user-cleanup.processor.ts), então não precisa remover o job BullMQ.
   */
  async reactivate(id: string): Promise<User> {
    return this.prisma.user.update({
      where: { id },
      data: { deletedAt: null, hardDeleteScheduledAt: null },
    });
  }

  /**
   * Sprint 64: hard-delete GDPR Art.17 pós grace period. Cascade FK apaga
   * as 11 relações User em uma transação implícita Prisma.
   */
  async hardDelete(id: string): Promise<void> {
    await this.prisma.user.delete({ where: { id } });
  }

  /**
   * Sprint 95: paginação de users soft-deleted pro admin UI. Ordena por
   * deletedAt desc (mais recentes primeiro, grace window ainda ampla).
   * Count + findMany em transação pra evitar leitura inconsistente sob
   * writes concorrentes (soft-delete/reactivate).
   */
  async listSoftDeleted(
    limit: number,
    offset: number,
  ): Promise<{ items: User[]; total: number }> {
    const where: Prisma.UserWhereInput = { deletedAt: { not: null } };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        orderBy: { deletedAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total };
  }

  /**
   * Sprint 94: candidatos pro cron grace-reminder. Users soft-deleted (filtra
   * no SQL pra evitar scan global) + têm email (phone-only skip). O stage
   * exato (7d/1d) e idempotent guard ficam no processor pra manter query
   * simples e cacheável.
   */
  async findSoftDeletedForGraceReminder(): Promise<User[]> {
    return this.prisma.user.findMany({
      where: {
        deletedAt: { not: null },
        email: { not: null },
      },
    });
  }

  /**
   * Sprint 94: marca timestamp do último reminder enviado. Usado como
   * dedupe entre execuções do cron no mesmo dia.
   */
  async markGraceReminderSent(id: string, at: Date): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { graceReminderSentAt: at },
    });
  }

  /**
   * Sprint 257 (ADR 0059) GDPR Art.17 varredura diária idempotente.
   *
   * Substitui o padrão "delayed job 30d" por sweep: delayed jobs vivem só
   * no Redis, e Render KV FREE (migração 2026-12-03) não persiste. Qualquer
   * restart perderia schedules e users soft-deletados >30d passados
   * ficariam sem hard-delete (violação GDPR Art.17).
   *
   * Query puxa users com `deletedAt < threshold` (threshold = now - 30d).
   * Idempotente: user já hard-deletado não aparece (row removida); user
   * reativado tem deletedAt=null (filtro `not: null`). Scheduler cron
   * re-enfileira todo dia; worker aplica safety checks antes do
   * `prisma.user.delete`.
   */
  async findUsersDueForHardDelete(
    threshold: Date,
  ): Promise<Array<{ id: string; deletedAt: Date | null }>> {
    return this.prisma.user.findMany({
      where: {
        deletedAt: { not: null, lt: threshold },
      },
      select: { id: true, deletedAt: true },
    });
  }

  /**
   * Sprint 63 GDPR Art. 20 (data portability). Agrega todas as entidades
   * per-user num único payload de export. Cross-feature por natureza; DSR
   * fica contido no users module (não espalha repos em services).
   */
  async exportUserData(id: string) {
    return this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: {
        favorites: {
          include: {
            product: { select: { id: true, name: true, brand: true } },
          },
        },
        shoppingLists: {
          where: { deletedAt: null },
          include: {
            items: {
              include: {
                product: { select: { id: true, name: true } },
              },
            },
          },
        },
        reviews: {
          where: { deletedAt: null },
          include: {
            product: { select: { id: true, name: true } },
          },
        },
        alerts: {
          include: {
            product: { select: { id: true, name: true } },
          },
        },
        receipts: {
          where: { deletedAt: null },
          include: {
            items: true,
          },
        },
        familyProfile: true,
        familyBaskets: {
          where: { deletedAt: null },
          include: {
            items: true,
          },
        },
        searchHistory: true,
      },
    });
  }

  /**
   * Sprint 63 GDPR Art. 17 (right to be forgotten). Transaction:
   * soft-delete user + revoga refresh tokens + zera consent (user não existe
   * mais, não pode manter tracking consent).
   */
  async softDeleteWithRevoke(id: string): Promise<User> {
    // Sprint 64: além do soft-delete + token revoke, agenda hard-delete
    // em 30d via hardDeleteScheduledAt. Worker user-cleanup processa.
    return this.prisma.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const now = new Date();
      const scheduledFor = new Date(
        now.getTime() + 30 * 24 * 60 * 60 * 1000,
      );
      return tx.user.update({
        where: { id },
        data: {
          deletedAt: now,
          hardDeleteScheduledAt: scheduledFor,
          cookieConsentLevel: null,
          cookiesAcceptedAt: null,
        },
      });
    });
  }
}
