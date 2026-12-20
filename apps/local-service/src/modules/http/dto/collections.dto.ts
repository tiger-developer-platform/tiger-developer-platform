import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const NAME_MAX = 200;
/** Longest pre-request script. */
const SCRIPT_MAX = 200_000;

export class HttpCollectionNameDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;
}

export class CreateHttpNodeDto {
  @IsUUID()
  collectionId!: string;

  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @IsIn(['folder', 'request'])
  kind!: 'folder' | 'request';

  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsOptional()
  @IsObject()
  request?: Record<string, unknown> | null;
}

export class HttpImportItemDto {
  @IsIn(['folder', 'request'])
  kind!: 'folder' | 'request';

  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsOptional()
  @IsObject()
  request?: Record<string, unknown> | null;

  @IsOptional()
  @IsObject()
  auth?: Record<string, unknown> | null;

  @IsOptional()
  @IsString()
  @MaxLength(SCRIPT_MAX)
  script?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5_000)
  @ValidateNested({ each: true })
  @Type(() => HttpImportItemDto)
  children?: HttpImportItemDto[];
}

export class ImportHttpCollectionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsArray()
  @ArrayMaxSize(5_000)
  @ValidateNested({ each: true })
  @Type(() => HttpImportItemDto)
  items!: HttpImportItemDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HttpEnvironmentVariableDto)
  variables?: HttpEnvironmentVariableDto[];

  @IsOptional()
  @IsObject()
  auth?: Record<string, unknown> | null;

  @IsOptional()
  @IsString()
  @MaxLength(SCRIPT_MAX)
  script?: string;
}

export class UpdateHttpNodeDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name?: string;

  @IsOptional()
  @IsObject()
  request?: Record<string, unknown>;

  /** Folders only; null: inherit the collection's. */
  @IsOptional()
  @IsObject()
  auth?: Record<string, unknown> | null;

  /** Folders only. */
  @IsOptional()
  @IsString()
  @MaxLength(SCRIPT_MAX)
  script?: string;
}

export class MoveHttpNodeDto {
  @IsUUID()
  collectionId!: string;

  @IsOptional()
  @IsUUID()
  parentId!: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  index?: number;
}

export class HttpEnvironmentVariableDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  id!: string;

  /** Used as {{name}}: no braces or line breaks. */
  @IsString()
  @MaxLength(200)
  @Matches(/^[^{}\r\n]*$/, { message: 'Variable names cannot contain braces or line breaks.' })
  name!: string;

  @IsString()
  @MaxLength(65_536)
  value!: string;

  @IsBoolean()
  enabled!: boolean;

  @IsBoolean()
  secret!: boolean;
}

export class SaveHttpEnvironmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HttpEnvironmentVariableDto)
  variables!: HttpEnvironmentVariableDto[];
}

export class UpdateHttpCollectionSettingsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HttpEnvironmentVariableDto)
  variables!: HttpEnvironmentVariableDto[];

  @IsOptional()
  @IsObject()
  auth!: Record<string, unknown> | null;

  /** Omitted: unchanged. */
  @IsOptional()
  @IsString()
  @MaxLength(SCRIPT_MAX)
  script?: string;
}
