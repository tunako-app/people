import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import type { Request, Response } from 'express';
import { Access } from './access';
import { langOf } from './i18n';
import { ImportsService } from './imports/imports.service';
import { SettingsService } from './settings/settings.service';
import { TodoService } from './todo.service';
import { bad } from './util';

const MAX_CSV_BYTES = 5_000_000;

async function readText(req: Request): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_CSV_BYTES) bad('the file is too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

@Controller()
export class AdminController {
  constructor(
    private readonly settings: SettingsService,
    private readonly imports: ImportsService,
    private readonly todo: TodoService,
    private readonly access: Access,
  ) {}

  @Get('todo')
  async todoList(
    @CurrentUser() user: AuthUser,
    @Headers('accept-language') lang?: string,
    @Query('limit') limit?: string,
  ) {
    const n = Math.min(100, Math.max(1, Number(limit ?? 20) || 20));
    return this.todo.list(user, await this.access.lens(user.id), langOf(lang), n);
  }

  // ---- roles and visibility ----

  @Get('settings/roles')
  async roles(@CurrentUser() user: AuthUser) {
    return this.settings.getRoles(await this.access.lens(user.id));
  }

  @Put('settings/roles')
  async setRoles(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.settings.setRoles(await this.access.lens(user.id), body);
  }

  @Get('settings/visibility')
  visibility() {
    return this.settings.visibility();
  }

  @Put('settings/visibility')
  async setVisibility(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.settings.setVisibility(await this.access.lens(user.id), body);
  }

  @Get('access-log')
  async accessLog(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.settings.accessLog(await this.access.lens(user.id), q);
  }

  // ---- imports ----

  /** JSON `{ source, records }`, or `text/csv` with `?source=csv` (the body is read by hand: the kit parses JSON only). */
  @Post('imports')
  async preview(
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Query('source') source: string | undefined,
    @Body() body: unknown,
  ) {
    const lens = await this.access.lens(user.id);
    const isCsv = (req.headers['content-type'] ?? '').startsWith('text/csv');
    if (isCsv && source !== 'csv') bad('give source=csv with a text/csv body');
    const parsed = this.imports.recordsOf(source ?? '', body, isCsv ? await readText(req) : undefined);
    return this.imports.preview(user, lens, parsed.source, parsed.records);
  }

  @Get('imports/csv-template')
  csvTemplate(@Res() res: Response) {
    res.type('text/csv').send(this.imports.csvTemplate());
  }

  @Get('imports/:id')
  async getImport(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.imports.get(await this.access.lens(user.id), id);
  }

  @Post('imports/:id/reconcile')
  @HttpCode(200)
  async reconcile(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.imports.reconcile(await this.access.lens(user.id), id, body);
  }

  @Post('imports/:id/apply')
  @HttpCode(200)
  async apply(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.imports.apply(user, await this.access.lens(user.id), id);
  }
}
