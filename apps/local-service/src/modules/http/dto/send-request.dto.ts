import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { HttpMethod, HttpTlsProtocol } from '@tiger-developer-platform/contracts';

import { TLS_PROTOCOLS } from '../transport';
import { HttpOAuthRequestDto } from './oauth.dto';

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** Header field name (RFC 9110 token). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export class HttpHeaderDto {
  @IsString()
  @MaxLength(256)
  @Matches(HEADER_NAME, { message: 'Header names may only contain letters, digits and !#$%&\'*+.^_`|~-' })
  name!: string;

  @IsString()
  @MaxLength(16_384)
  value!: string;
}

export class HttpMultipartFileDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1_024)
  fileName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  contentType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4_096)
  path?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30 * 1024 * 1024)
  contentBase64?: string;
}

export class HttpMultipartPartDto {
  @IsString()
  @MaxLength(1_024)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10 * 1024 * 1024)
  value?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => HttpMultipartFileDto)
  file?: HttpMultipartFileDto;
}

export class SendHttpRequestDto {
  @IsIn(HTTP_METHODS)
  method!: HttpMethod;

  @IsString()
  @MaxLength(8_192)
  url!: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => HttpHeaderDto)
  headers!: HttpHeaderDto[];

  @IsOptional()
  @IsString()
  @MaxLength(30 * 1024 * 1024)
  body?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1_000)
  @Max(600_000)
  timeoutMs?: number;

  @IsOptional()
  @IsBoolean()
  followRedirects?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  maxRedirects?: number;

  @IsOptional()
  @IsBoolean()
  followOriginalMethod?: boolean;

  @IsOptional()
  @IsBoolean()
  followAuthorizationHeader?: boolean;

  @IsOptional()
  @IsBoolean()
  encodeUrl?: boolean;

  @IsOptional()
  @IsBoolean()
  http2?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(TLS_PROTOCOLS, { each: true })
  tlsDisabledProtocols?: HttpTlsProtocol[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_@=+!.-]{1,100}$/, { each: true, message: 'Cipher suites are OpenSSL names such as ECDHE-RSA-AES128-GCM-SHA256.' })
  ciphers?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HttpMultipartPartDto)
  multipart?: HttpMultipartPartDto[] | null;

  @IsOptional()
  @IsBoolean()
  insecure?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => HttpOAuthRequestDto)
  oauth?: HttpOAuthRequestDto | null;
}
