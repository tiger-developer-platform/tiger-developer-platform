import { Body, Controller, Get, Put } from '@nestjs/common';
import type { HttpProxySettings } from '@tiger-developer-platform/contracts';

import { SaveHttpProxyDto } from '../dto/proxy.dto';
import { HttpProxyService } from './http-proxy.service';

@Controller('http/proxy')
export class HttpProxyController {
  constructor(private readonly proxy: HttpProxyService) {}

  @Get()
  get(): HttpProxySettings {
    return this.proxy.get();
  }

  @Put()
  save(@Body() payload: SaveHttpProxyDto): HttpProxySettings {
    return this.proxy.save(payload);
  }
}
