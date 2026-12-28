import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

const NAME_MAX = 256;
const SQL_MAX = 200_000;
const MAX_TABLES = 1000;

export class EndpointDto {
  @IsUUID()
  connectionId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  schema!: string;
}

export class PlanTableDto {
  @IsOptional()
  @IsString()
  @MaxLength(NAME_MAX)
  source?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SQL_MAX)
  query?: string;

  @IsOptional()
  @IsString()
  @MaxLength(NAME_MAX)
  target?: string;
}

export class PlanMigrationDto {
  @ValidateNested()
  @Type(() => EndpointDto)
  source!: EndpointDto;

  @ValidateNested()
  @Type(() => EndpointDto)
  target!: EndpointDto;

  @IsIn(['target', 'keep', 'upper', 'lower'])
  naming!: 'target' | 'keep' | 'upper' | 'lower';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TABLES)
  @ValidateNested({ each: true })
  @Type(() => PlanTableDto)
  tables!: PlanTableDto[];
}

export class ColumnDto {
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(NAME_MAX)
  source!: string | null;

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(SQL_MAX)
  expression!: string | null;

  @IsString()
  @MaxLength(1000)
  sourceType!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  target!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  targetType!: string;

  @IsBoolean()
  nullable!: boolean;

  @IsBoolean()
  key!: boolean;

  @IsBoolean()
  include!: boolean;
}

export class TableDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  id!: string;

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(NAME_MAX)
  source!: string | null;

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(SQL_MAX)
  query!: string | null;

  @IsString()
  @MaxLength(SQL_MAX)
  where!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  target!: string;

  @IsIn(['append', 'empty', 'recreate'])
  action!: 'append' | 'empty' | 'recreate';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ColumnDto)
  columns!: ColumnDto[];

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(SQL_MAX)
  ddl!: string | null;

  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(SQL_MAX, { each: true })
  after!: string[];
}

export class OptionsDto {
  @IsIn(['insert', 'skip', 'update'])
  writeMode!: 'insert' | 'skip' | 'update';

  @IsInt()
  @Min(1)
  @Max(8)
  parallel!: number;

  @IsInt()
  @Min(1)
  @Max(50_000)
  batchRows!: number;

  @IsInt()
  @Min(0)
  @Max(100_000_000)
  rowsPerSecond!: number;

  @IsInt()
  @Min(0)
  @Max(1_000_000)
  maxErrors!: number;

  @IsBoolean()
  trimChar!: boolean;

  @IsBoolean()
  verify!: boolean;

  @IsBoolean()
  readUncommitted!: boolean;
}

export class StartMigrationDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  @ValidateNested()
  @Type(() => EndpointDto)
  source!: EndpointDto;

  @ValidateNested()
  @Type(() => EndpointDto)
  target!: EndpointDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TABLES)
  @ValidateNested({ each: true })
  @Type(() => TableDto)
  tables!: TableDto[];

  @ValidateNested()
  @Type(() => OptionsDto)
  options!: OptionsDto;
}

/** A table of the source or, for its CREATE TABLE, of the target. */
export class TableAtDto {
  @ValidateNested()
  @Type(() => EndpointDto)
  endpoint!: EndpointDto;

  @ValidateNested()
  @Type(() => TableDto)
  table!: TableDto;

  @IsOptional()
  @IsBoolean()
  count?: boolean;
}
