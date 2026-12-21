import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  cancelEmailBatchSchema,
  confirmEmailBatchSchema,
  previewEmailBatchSchema,
} from '@recruit/shared';
import type {
  CancelEmailBatchInput,
  ConfirmEmailBatchInput,
  EmailBatch,
  PreviewEmailBatchInput,
} from '@recruit/shared';
import { ProfileExistsPipe } from '../common/pipes/profile-exists.pipe';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EmailBatchService } from './email-batch.service';
import { EmailDispatchService } from './email-dispatch.service';
import { EmailPreviewService } from './email-preview.service';

@Controller('application-batches')
export class EmailBatchController {
  constructor(
    private readonly batches: EmailBatchService,
    private readonly previewService: EmailPreviewService,
    private readonly dispatch: EmailDispatchService,
  ) {}

  /** Só prévia: não reserva nem envia nada. */
  @Post('preview')
  preview(
    @Body(new ZodValidationPipe(previewEmailBatchSchema))
    input: PreviewEmailBatchInput,
  ): Promise<EmailBatch> {
    return this.previewService.preview(input);
  }

  /**
   * Põe na fila o que você aprovou e começa a enviar. A resposta é o lote como
   * ficou na fila; o andamento sai do GET.
   */
  @Post(':id/confirm')
  async confirm(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(confirmEmailBatchSchema))
    input: ConfirmEmailBatchInput,
  ): Promise<EmailBatch> {
    const batch = await this.previewService.confirm(id, input);

    this.dispatch.dispatch(input.profileId);

    return batch;
  }

  /** Tira da fila o que ainda não começou a sair. */
  @Post(':id/cancel')
  cancel(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(cancelEmailBatchSchema))
    input: CancelEmailBatchInput,
  ): Promise<EmailBatch> {
    return this.batches.cancel(id, input.profileId);
  }

  /** Histórico: os lotes do perfil, do mais novo para o mais antigo. */
  @Get()
  list(
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<EmailBatch[]> {
    return this.batches.listRecent(profileId);
  }

  @Get(':id')
  findById(
    @Param('id') id: string,
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<EmailBatch> {
    return this.batches.findById(id, profileId);
  }
}
