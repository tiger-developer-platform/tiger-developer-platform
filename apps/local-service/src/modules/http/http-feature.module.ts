import { Module } from '@nestjs/common';

import { CredentialModule } from '../../core/credentials/credential.module';
import { HttpCertificatesController } from './certificates/http-certificates.controller';
import { HttpCertificatesService } from './certificates/http-certificates.service';
import { HttpCollectionsController } from './collections/http-collections.controller';
import { HttpCollectionsService } from './collections/http-collections.service';
import { HttpEnvironmentsController } from './environments/http-environments.controller';
import { HttpEnvironmentsService } from './environments/http-environments.service';
import { HttpController } from './http.controller';
import { HttpBackupService } from './http-backup.service';
import { HttpClientService } from './http-client.service';
import { OAuthController } from './oauth/oauth.controller';
import { OAuthService } from './oauth/oauth.service';
import { HttpProxyController } from './proxy/http-proxy.controller';
import { HttpProxyService } from './proxy/http-proxy.service';
import { HttpScenariosController } from './scenarios/http-scenarios.controller';
import { HttpScenariosService } from './scenarios/http-scenarios.service';
import { HttpWebSocketController } from './websocket/http-websocket.controller';
import { HttpWebSocketService } from './websocket/http-websocket.service';

/** HTTP client feature: API requests and WebSocket connections, saved collections, environments, OAuth 2.0, client certificates, the proxy and test scenarios. */
@Module({
  imports: [CredentialModule],
  controllers: [HttpController, HttpCollectionsController, HttpEnvironmentsController, OAuthController, HttpCertificatesController, HttpProxyController, HttpWebSocketController, HttpScenariosController],
  providers: [HttpClientService, HttpCollectionsService, HttpEnvironmentsService, OAuthService, HttpCertificatesService, HttpProxyService, HttpWebSocketService, HttpScenariosService, HttpBackupService],
  // The load test module sends through the same client; AI calls use the same proxy.
  exports: [HttpClientService, HttpProxyService],
})
export class HttpFeatureModule {}
