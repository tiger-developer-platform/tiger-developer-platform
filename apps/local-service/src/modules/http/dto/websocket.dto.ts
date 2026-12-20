import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

import { HttpOAuthRequestDto } from './oauth.dto';
import { HttpHeaderDto } from './send-request.dto';

export class WebSocketConnectDto {
  @IsString()
  @MaxLength(8_192)
  @Matches(/^(wss?|https?):\/\//i, { message: 'The address must start with ws://, wss://, http:// or https://.' })
  url!: string;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => HttpHeaderDto)
  headers!: HttpHeaderDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, { each: true, message: 'Subprotocol names may only contain letters, digits and !#$%&\'*+.^_`|~-' })
  protocols?: string[];

  @IsOptional()
  @IsBoolean()
  insecure?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => HttpOAuthRequestDto)
  oauth?: HttpOAuthRequestDto | null;
}

export class WebSocketMessageDto {
  @IsString()
  @MaxLength(10 * 1024 * 1024)
  data!: string;

  @IsOptional()
  @IsBoolean()
  binary?: boolean;
}

export class WebSocketCloseDto {
  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(4999)
  code?: number;

  @IsOptional()
  @IsString()
  @MaxLength(123)
  reason?: string;
}
