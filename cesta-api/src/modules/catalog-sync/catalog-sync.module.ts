import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { RevalidateModule } from '../../common/revalidate/revalidate.module';
import { PRICE_ALERTS_QUEUE } from '../alerts/alerts.processor';
import { AlcampoAdapter } from './adapters/alcampo.adapter';
import { AldiAdapter } from './adapters/aldi.adapter';
import { CarrefourAdapter } from './adapters/carrefour.adapter';
import { DiaAdapter } from './adapters/dia.adapter';
import { EroskiAdapter } from './adapters/eroski.adapter';
import { FroizAdapter } from './adapters/froiz.adapter';
import { LidlAdapter } from './adapters/lidl.adapter';
import { MercadonaAdapter } from './adapters/mercadona.adapter';
import {
  BACKFILL_IMAGES_QUEUE,
  BackfillImagesProcessor,
} from './backfill-images.processor';
import { BackfillImagesRepository } from './backfill-images.repository';
import { BackfillImagesService } from './backfill-images.service';
import { CatalogSyncController } from './catalog-sync.controller';
import {
  CATALOG_SYNC_MANUAL_QUEUE,
  CATALOG_SYNC_QUEUE,
  CatalogSyncManualProcessor,
  CatalogSyncProcessor,
} from './catalog-sync.processor';
import { CatalogSyncRepository } from './catalog-sync.repository';
import { CatalogSyncService } from './catalog-sync.service';
import { NutritionEnrichmentRepository } from './nutrition-enrichment.repository';
import { NutritionEnrichmentService } from './nutrition-enrichment.service';

@Module({
  imports: [
    RevalidateModule,
    BullModule.registerQueue(
      { name: CATALOG_SYNC_QUEUE },
      { name: CATALOG_SYNC_MANUAL_QUEUE },
      { name: PRICE_ALERTS_QUEUE },
      { name: BACKFILL_IMAGES_QUEUE },
    ),
  ],
  controllers: [CatalogSyncController],
  providers: [
    CatalogSyncService,
    CatalogSyncRepository,
    CatalogSyncProcessor,
    CatalogSyncManualProcessor,
    BackfillImagesRepository,
    BackfillImagesService,
    BackfillImagesProcessor,
    NutritionEnrichmentRepository,
    NutritionEnrichmentService,
    MercadonaAdapter,
    CarrefourAdapter,
    AlcampoAdapter,
    DiaAdapter,
    EroskiAdapter,
    FroizAdapter,
    LidlAdapter,
    AldiAdapter,
  ],
  exports: [CatalogSyncService, NutritionEnrichmentService],
})
export class CatalogSyncModule {}
