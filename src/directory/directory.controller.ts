import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { type AuthUser, CurrentUser } from '@tunako/nest';
import { Access } from '../access';
import { DirectoryService } from './directory.service';

@Controller()
export class DirectoryController {
  constructor(
    private readonly directory: DirectoryService,
    private readonly access: Access,
  ) {}

  @Get('teams')
  teams() {
    return this.directory.teams();
  }

  @Post('teams')
  async createTeam(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.directory.createTeam(user, await this.access.lens(user.id), body);
  }

  @Get('teams/:id')
  team(@Param('id') id: string) {
    return this.directory.team(id);
  }

  @Patch('teams/:id')
  async updateTeam(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.directory.updateTeam(user, await this.access.lens(user.id), id, body);
  }

  @Delete('teams/:id')
  @HttpCode(204)
  async deleteTeam(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.directory.deleteTeam(user, await this.access.lens(user.id), id);
  }

  @Get('teams/:id/members')
  async members(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.directory.members(await this.access.lens(user.id), id);
  }

  @Get('sites')
  sites() {
    return this.directory.sites();
  }

  @Post('sites')
  async createSite(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.directory.createSite(await this.access.lens(user.id), body);
  }

  @Patch('sites/:id')
  async updateSite(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.directory.updateSite(await this.access.lens(user.id), id, body);
  }

  @Delete('sites/:id')
  @HttpCode(204)
  async deleteSite(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.directory.deleteSite(await this.access.lens(user.id), id);
  }

  @Get('job-templates')
  templates() {
    return this.directory.templates();
  }

  @Post('job-templates')
  async createTemplate(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.directory.createTemplate(await this.access.lens(user.id), body);
  }

  @Patch('job-templates/:id')
  async updateTemplate(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.directory.updateTemplate(await this.access.lens(user.id), id, body);
  }

  @Delete('job-templates/:id')
  @HttpCode(204)
  async deleteTemplate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.directory.deleteTemplate(await this.access.lens(user.id), id);
  }
}
