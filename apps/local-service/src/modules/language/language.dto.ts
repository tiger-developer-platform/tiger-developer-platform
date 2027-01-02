import type { LanguageMessage, LanguageServerRef } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsObject, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';

import type { RpcMessage } from './json-rpc';

export class LanguageServerDto implements LanguageServerRef {
  @IsUUID()
  projectId!: string;

  @IsString()
  @MaxLength(40)
  type!: string;
}

export class WindowServerDto extends LanguageServerDto {
  /** The window that asks. */
  @IsUUID()
  window!: string;
}

export class LanguageMessageDto implements LanguageMessage {
  @IsUUID()
  document!: string;

  @IsObject()
  message!: RpcMessage;
}

export class LanguageMessagesDto extends WindowServerDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => LanguageMessageDto)
  messages!: LanguageMessageDto[];
}

export class LanguageSourceDto extends LanguageServerDto {
  @IsString()
  @MaxLength(8000)
  uri!: string;
}
