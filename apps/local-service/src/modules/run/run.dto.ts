import type { RunConfigurationPayload, RunSettings, RunVariable } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';

export class RunVariableDto implements RunVariable {
  @IsString()
  @Matches(/^[^=\0\s]+$/, { message: 'Names of environment variables cannot be empty or have spaces or "=".' })
  @MaxLength(500)
  name!: string;

  @IsString()
  @MaxLength(30_000)
  value!: string;
}

export class RunConfigurationDto implements RunConfigurationPayload {
  @IsUUID()
  projectId!: string;

  @IsString()
  @MaxLength(50)
  type!: string;

  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(200)
  name!: string;

  /** Checked by the fields of the type. */
  @IsObject()
  settings!: RunSettings;

  @IsString()
  @MaxLength(20_000)
  args!: string;

  @IsString()
  @MaxLength(4000)
  workingDirectory!: string;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RunVariableDto)
  env!: RunVariableDto[];

  @IsString()
  @MaxLength(4000)
  envFile!: string;
}

export class TargetsQueryDto {
  @IsUUID()
  projectId!: string;

  @IsString()
  type!: string;

  /** Only in this file. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  path?: string;
}

export class ToolchainFolderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  home!: string;
}
