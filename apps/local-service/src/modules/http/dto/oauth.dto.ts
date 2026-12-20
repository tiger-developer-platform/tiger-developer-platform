import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import type { HttpOAuthGrant } from '@tiger-developer-platform/contracts';

/** "node-<id>", "col-<id>" or "tab-<id>". */
export const OAUTH_OWNER = /^(node|col|tab)-[A-Za-z0-9-]{1,100}$/;

export class HttpOAuthConfigDto {
  @IsIn(['authorization_code', 'client_credentials', 'password', 'device_code'])
  grantType!: HttpOAuthGrant;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  authUrl?: string;

  @IsString()
  @MaxLength(4096)
  tokenUrl!: string;

  @IsString()
  @MaxLength(1024)
  clientId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  clientSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  scope?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  redirectUri?: string;

  @IsOptional()
  @IsIn(['basic', 'body'])
  clientAuth?: 'basic' | 'body';

  @IsOptional()
  @IsBoolean()
  usePkce?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  password?: string;

  @IsOptional()
  @IsBoolean()
  insecure?: boolean;
}

export class HttpOAuthRequestDto {
  @Matches(OAUTH_OWNER)
  owner!: string;

  @ValidateNested()
  @Type(() => HttpOAuthConfigDto)
  config!: HttpOAuthConfigDto;
}

export class MoveOAuthTokenDto {
  @Matches(OAUTH_OWNER)
  from!: string;

  @Matches(OAUTH_OWNER)
  to!: string;
}
