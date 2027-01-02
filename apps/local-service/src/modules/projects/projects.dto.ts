import type { AddProjectPayload, ProjectFileRef, SaveProjectFilePayload } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBase64, IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';

const MAX_PATH = 8000;

export class AddProjectDto implements AddProjectPayload {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PATH)
  path!: string;

  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsUUID()
  collectionId?: string | null;
}

export class RenameProjectDto {
  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name!: string;
}

export class TrustDto {
  @IsBoolean()
  trusted!: boolean;
}

export class PathDto {
  @IsString()
  @MaxLength(MAX_PATH)
  path!: string;
}

export class FoldersDto {
  @IsArray()
  @ArrayMaxSize(5000)
  @IsString({ each: true })
  @MaxLength(MAX_PATH, { each: true })
  paths!: string[];
}

export class CreateEntryDto extends PathDto {
  @IsBoolean()
  folder!: boolean;
}

export class MoveEntryDto {
  @IsString()
  @MaxLength(MAX_PATH)
  from!: string;

  @IsString()
  @MaxLength(MAX_PATH)
  to!: string;
}

export class SaveFileDto extends PathDto implements SaveProjectFilePayload {
  @ValidateIf((_, value) => value !== '')
  @IsBase64()
  data!: string;

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(100)
  version!: string | null;

  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}

export class FileRefDto extends PathDto implements ProjectFileRef {
  @IsUUID()
  projectId!: string;
}

export class StampsDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => FileRefDto)
  files!: FileRefDto[];
}
