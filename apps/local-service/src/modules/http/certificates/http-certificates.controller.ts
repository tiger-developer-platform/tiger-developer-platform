import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import type { HttpCaCertificate, HttpClientCertificate } from '@tiger-developer-platform/contracts';

import { CertificateMatchDto, SaveHttpCaCertificateDto, SaveHttpClientCertificateDto } from '../dto/certificates.dto';
import { HttpCertificatesService } from './http-certificates.service';

@Controller('http/certificates')
export class HttpCertificatesController {
  constructor(private readonly certificates: HttpCertificatesService) {}

  @Get('ca')
  listCa(): HttpCaCertificate[] {
    return this.certificates.listCa();
  }

  @Post('ca')
  createCa(@Body() payload: SaveHttpCaCertificateDto): HttpCaCertificate {
    return this.certificates.saveCa(null, payload);
  }

  @Put('ca/:id')
  updateCa(@Param('id') id: string, @Body() payload: SaveHttpCaCertificateDto): HttpCaCertificate {
    return this.certificates.saveCa(id, payload);
  }

  @Delete('ca/:id')
  @HttpCode(204)
  deleteCa(@Param('id') id: string): void {
    this.certificates.deleteCa(id);
  }

  @Get()
  list(): HttpClientCertificate[] {
    return this.certificates.list();
  }

  @Post()
  create(@Body() payload: SaveHttpClientCertificateDto): HttpClientCertificate {
    return this.certificates.create(payload);
  }

  /** The certificate a request to this URL would use (POST: the URL may hold secrets). */
  @Post('match')
  @HttpCode(200)
  match(@Body() body: CertificateMatchDto): { certificate: HttpClientCertificate | null } {
    return { certificate: this.certificates.matchFor(body.url) };
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() payload: SaveHttpClientCertificateDto): HttpClientCertificate {
    return this.certificates.update(id, payload);
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@Param('id') id: string): void {
    this.certificates.delete(id);
  }
}
