import { Injectable, type OnModuleInit } from '@nestjs/common';
import * as path from 'node:path';

import { SoftwareStore } from '../../core/software/software-store';
import { StorageService } from '../../core/storage/storage.service';
import { HttpProxyService } from '../http/proxy/http-proxy.service';

/** The program files of servers, in the folder that has everything of this module. */
@Injectable()
export class ServerSoftwareService extends SoftwareStore implements OnModuleInit {
  constructor(storage: StorageService, proxy: HttpProxyService) {
    super(
      () => path.join(storage.getDataDirectory(), 'servers'),
      () => proxy.dispatcher(false),
    );
  }

  onModuleInit(): void {
    this.cleanUp();
  }
}
