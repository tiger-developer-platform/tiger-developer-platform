import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import type { RunningTerminal, TerminalInfo, TerminalShells } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { OpenTerminalDto, RenameTerminalDto, TerminalInputDto, TerminalSizeDto } from './terminal.dto';
import { TerminalsService } from './terminals.service';

@Controller('terminals')
export class TerminalController {
  constructor(private readonly terminals: TerminalsService) {}

  @Get('shells')
  shells(): Promise<TerminalShells> {
    return this.terminals.shells();
  }

  /** Terminals where a program runs: asked about before they are closed. */
  @Get('running')
  running(): Promise<RunningTerminal[]> {
    return this.terminals.running();
  }

  /** What all terminals show, as an NDJSON stream that stays open. */
  @Get('events')
  events(@Res() res: Response): void {
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const stop = this.terminals.watch({
      send: (event) => res.write(`${JSON.stringify(event)}\n`),
      end: () => res.end(),
    });
    res.on('drain', () => this.terminals.resume());
    res.on('close', stop);
  }

  @Post()
  open(@Body() body: OpenTerminalDto): Promise<TerminalInfo> {
    return this.terminals.open(body);
  }

  @Post(':id/input')
  @HttpCode(204)
  input(@Param('id', ParseUUIDPipe) id: string, @Body() body: TerminalInputDto): void {
    this.terminals.write(id, body.data);
  }

  @Put(':id/size')
  @HttpCode(204)
  resize(@Param('id', ParseUUIDPipe) id: string, @Body() body: TerminalSizeDto): void {
    this.terminals.resize(id, body.cols, body.rows);
  }

  @Put(':id/name')
  rename(@Param('id', ParseUUIDPipe) id: string, @Body() body: RenameTerminalDto): TerminalInfo {
    return this.terminals.rename(id, body.name.trim());
  }

  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string): void {
    this.terminals.stopTask(id);
  }

  @Post(':id/restart')
  async restart(@Param('id', ParseUUIDPipe) id: string): Promise<{ id: string }> {
    return { id: await this.terminals.restartTask(id) };
  }

  @Delete(':id')
  @HttpCode(204)
  close(@Param('id', ParseUUIDPipe) id: string): void {
    this.terminals.close(id);
  }
}
