import type { AiChatAttachment, AiChatImage, AiProviderId, AiToolDecision, DatabaseType } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDefined, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateIf, ValidateNested } from 'class-validator';

import { AI_PROVIDERS } from '../ai-providers';

class ChatImageDto implements AiChatImage {
  @IsIn(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  mime!: AiChatImage['mime'];

  /** Up to 5 MB, the least any provider takes. */
  @IsString()
  @MaxLength(7_000_000)
  @Matches(/^[A-Za-z0-9+/]+={0,2}$/)
  data!: string;
}

class ChatAttachmentDto implements AiChatAttachment {
  @IsIn(['query', 'schema', 'request', 'load', 'note', 'file', 'image'])
  kind!: AiChatAttachment['kind'];

  @IsString()
  @MaxLength(300)
  title!: string;

  @IsString()
  @MaxLength(200_000)
  text!: string;

  @ValidateIf((item: AiChatAttachment) => item.kind === 'image')
  @IsDefined()
  @ValidateNested()
  @Type(() => ChatImageDto)
  image?: ChatImageDto;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  tabId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  connectionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  schema?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  databaseType?: DatabaseType;
}

class ChatComputerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  folder!: string;
}

export class SendChatDto {
  @IsString()
  @MaxLength(200_000)
  text!: string;

  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatAttachmentDto)
  attachments!: ChatAttachmentDto[];

  @IsIn(AI_PROVIDERS.map((provider) => provider.id))
  provider!: AiProviderId;

  @IsString()
  @MaxLength(200)
  model!: string;

  @IsOptional()
  @IsUUID()
  replaceFrom?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID(undefined, { each: true })
  mcpServers?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => ChatComputerDto)
  computer?: ChatComputerDto;
}

export class DecideToolDto {
  @IsIn(['allow', 'chat', 'always', 'decline', 'stop'])
  decision!: AiToolDecision;
}

export class RenameChatDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;
}
