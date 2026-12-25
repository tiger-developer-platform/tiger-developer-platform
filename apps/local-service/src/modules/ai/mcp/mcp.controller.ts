import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { McpServer } from '@tiger-developer-platform/contracts';

import { SaveMcpPolicyDto, SaveMcpServerDto } from './mcp.dto';
import { McpService } from './mcp.service';

/** MCP servers for the AI chat. */
@Controller('ai/mcp')
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Get()
  list(): McpServer[] {
    return this.mcp.list();
  }

  @Post()
  create(@Body() body: SaveMcpServerDto): McpServer {
    return this.mcp.create(body);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveMcpServerDto): Promise<McpServer> {
    return this.mcp.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.mcp.remove(id);
  }

  /** Starts or reaches the server (again) and reads its tools. */
  @Post(':id/connect')
  @HttpCode(200)
  connect(@Param('id', ParseUUIDPipe) id: string): Promise<McpServer> {
    return this.mcp.connect(id);
  }

  @Put(':id/policy')
  setPolicy(@Param('id', ParseUUIDPipe) id: string, @Body() { tool, policy }: SaveMcpPolicyDto): McpServer {
    return this.mcp.setPolicy(id, tool, policy);
  }
}
