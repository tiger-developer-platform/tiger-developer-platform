import { applyDecorators } from '@nestjs/common';
import type { CreateServerPayload, ServerProgramSource, ServerSettings, UpdateServerPayload } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export class UpdateServerDto implements UpdateServerPayload {
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name!: string;

  /** Lower ones need special rights on most systems. */
  @IsInt()
  @Min(1024)
  @Max(65535)
  port!: number;

  /** Checked by the fields of the recipe. */
  @IsObject()
  settings!: ServerSettings;

  @IsString()
  @MaxLength(20_000)
  extra!: string;
}

const IsVersion = () => applyDecorators(IsOptional(), Matches(/^\d+(\.\d+){1,3}$/), MaxLength(30));
const IsPath = () => applyDecorators(IsOptional(), IsString(), IsNotEmpty(), MaxLength(4000));

export class ServerProgramDto implements ServerProgramSource {
  @IsVersion()
  version?: string;

  @IsPath()
  archive?: string;

  @IsPath()
  home?: string;
}

export class CreateServerDto extends UpdateServerDto implements CreateServerPayload {
  @IsString()
  @MaxLength(50)
  product!: string;

  @IsVersion()
  version?: string;

  @IsPath()
  archive?: string;

  @IsPath()
  home?: string;

  @IsOptional()
  @IsUUID()
  collectionId?: string | null;
}

export class LogQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  after!: number;
}
