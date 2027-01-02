import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { MessagingConnection, MessagingDestination, MessagingDestinationDetail, MessagingGroup, MessagingMessage, MessagingServerInfo, MessagingTailEvent, SendMessagesResult } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { MoveToCollectionDto } from '../../core/item-collections/item-collections.dto';
import { MessagingConnectionsService } from './connections.service';
import { CreateDestinationDto, DestinationQueryDto, GroupsQueryDto, MessageQueryDto, ReadMessagesDto, SaveMessagingConnectionDto, SendMessagesDto, TailMessagesDto, TestMessagingConnectionDto } from './messaging.dto';

/** Aborted when the app stops waiting for the answer. */
function whenClosed(res: Response): AbortSignal {
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  return abort.signal;
}

/** Brokers: connections, what is in them, and their messages. Names are in the query, as they can have any character. */
@Controller('messaging/connections')
export class MessagingController {
  constructor(private readonly connections: MessagingConnectionsService) {}

  @Get()
  list(): MessagingConnection[] {
    return this.connections.list();
  }

  @Post()
  create(@Body() body: SaveMessagingConnectionDto): MessagingConnection {
    return this.connections.create(body);
  }

  @Post('test')
  @HttpCode(200)
  test(@Body() body: TestMessagingConnectionDto): Promise<MessagingServerInfo> {
    const { driver, target } = this.connections.prepare(body);
    return driver.test(target);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveMessagingConnectionDto): MessagingConnection {
    return this.connections.update(id, body);
  }

  @Put(':id/collection')
  move(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveToCollectionDto): MessagingConnection {
    return this.connections.move(id, body.collectionId);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): void {
    this.connections.remove(id);
  }

  @Get(':id/destinations')
  destinations(@Param('id', ParseUUIDPipe) id: string): Promise<MessagingDestination[]> {
    const { driver, target } = this.connections.open(id);
    return driver.destinations(target);
  }

  @Post(':id/destinations')
  @HttpCode(204)
  async createDestination(@Param('id', ParseUUIDPipe) id: string, @Body() body: CreateDestinationDto): Promise<void> {
    const { driver, target, readOnly } = this.connections.open(id);
    if (readOnly) throw new ForbiddenException(`"${target.name}" is read-only: nothing can be created.`);
    if (!driver.create) throw new BadRequestException('Nothing can be created in this system.');
    await driver.create(target, body);
  }

  @Get(':id/destination')
  destination(@Param('id', ParseUUIDPipe) id: string, @Query() { name }: DestinationQueryDto): Promise<MessagingDestinationDetail> {
    const { driver, target } = this.connections.open(id);
    return driver.destination(target, name);
  }

  @Get(':id/groups')
  async groups(@Param('id', ParseUUIDPipe) id: string, @Query() { destination }: GroupsQueryDto): Promise<MessagingGroup[]> {
    const { driver, target } = this.connections.open(id);
    return (await driver.groups?.(target, destination)) ?? [];
  }

  @Post(':id/read')
  async read(@Param('id', ParseUUIDPipe) id: string, @Body() body: ReadMessagesDto, @Res() res: Response): Promise<void> {
    const signal = whenClosed(res);
    const { driver, target } = this.connections.open(id);
    const result = await driver.read(target, body, signal).catch((error: unknown) => {
      if (signal.aborted) return null;
      throw error;
    });
    if (result) res.status(200).json(result);
  }

  @Get(':id/message')
  message(@Param('id', ParseUUIDPipe) id: string, @Query() { name, message }: MessageQueryDto): Promise<MessagingMessage> {
    const { driver, target } = this.connections.open(id);
    return driver.message(target, name, message);
  }

  /** New messages as they arrive: an NDJSON stream that goes on until the app stops reading. */
  @Post(':id/tail')
  async tail(@Param('id', ParseUUIDPipe) id: string, @Body() body: TailMessagesDto, @Res() res: Response): Promise<void> {
    const { driver, target } = this.connections.open(id);
    const signal = whenClosed(res);
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const emit = (event: MessagingTailEvent) => {
      if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await driver.tail(target, body, emit, signal);
    } catch (error) {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@Param('id', ParseUUIDPipe) id: string, @Body() body: SendMessagesDto): Promise<SendMessagesResult> {
    const { driver, target, readOnly } = this.connections.open(id);
    if (readOnly) throw new ForbiddenException(`"${target.name}" is read-only: messages cannot be sent.`);
    return driver.send(target, body);
  }
}
