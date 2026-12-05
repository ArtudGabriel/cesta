import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { SupermarketFreshnessDto } from './dtos/supermarket-freshness.dto';
import { SupermarketsService } from './supermarkets.service';

@ApiTags('Supermarkets')
@Controller('supermarkets')
export class SupermarketsController {
  constructor(private readonly supermarketsService: SupermarketsService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Listar supermercados ativos' })
  findAll() {
    return this.supermarketsService.findAll();
  }

  // Sprint 278b (ADR 0098): endpoint estática registrada ANTES do :slug
  // param pra NestJS casar `/supermarkets/freshness` pelo path fixo, não
  // tratar como slug='freshness' (404).
  @Public()
  @Get('freshness')
  @ApiOperation({
    summary: 'Status de frescor per-supermarket (ADR 0098)',
    description:
      'Expõe lastSyncedAt, threshold per-slug (daily 48h / weekly 192h), freshCount/totalCount, freshPct, isStale. Base pra badge "DESACTUALIZADO" e baseline MVP.',
  })
  @ApiOkResponse({ type: [SupermarketFreshnessDto] })
  getFreshness(): Promise<SupermarketFreshnessDto[]> {
    return this.supermarketsService.getFreshness();
  }

  @Public()
  @Get(':slug')
  @ApiOperation({ summary: 'Buscar supermercado por slug' })
  findBySlug(@Param('slug') slug: string) {
    return this.supermarketsService.findBySlug(slug);
  }
}
