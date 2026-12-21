import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { previewEmailBatchSchema } from '@recruit/shared';
import type { EmailBatch, PreviewEmailBatchInput } from '@recruit/shared';
import { ProfileExistsPipe } from '../common/pipes/profile-exists.pipe';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EmailBatchService } from './email-batch.service';
import { EmailPreviewService } from './email-preview.service';

/**
 * Só prévia e leitura. Confirmar e cancelar existem nos services, testados, e
 * ganham rota junto com a tela de revisão (C4): rota de confirmação sem tela
 * que mostre o que se confirma não teria uso legítimo.
 */
@Controller('application-batches')
export class EmailBatchController {
  constructor(
    private readonly batches: EmailBatchService,
    private readonly previewService: EmailPreviewService,
  ) {}

  @Post('preview')
  preview(
    @Body(new ZodValidationPipe(previewEmailBatchSchema))
    input: PreviewEmailBatchInput,
  ): Promise<EmailBatch> {
    return this.previewService.preview(input);
  }

  @Get(':id')
  findById(
    @Param('id') id: string,
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<EmailBatch> {
    return this.batches.findById(id, profileId);
  }
}
