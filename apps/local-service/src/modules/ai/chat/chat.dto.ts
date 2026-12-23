import type { AiChatAttachment, AiProviderId, DatabaseType } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';

import { AI_PROVIDERS } from '../ai-providers';

class ChatAttachmentDto implements AiChatAttachment {
  @IsIn(['query', 'schema', 'request'])
  kind!: AiChatAttachment['kind'];

  @IsString()
  @MaxLength(300)
  title!: string;

  @IsString()
  @MaxLength(200_000)
  text!: string;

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
}

export class RenameChatDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;
}
