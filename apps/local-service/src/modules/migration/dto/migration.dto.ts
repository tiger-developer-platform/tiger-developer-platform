import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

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

  @IsOptional()
  @IsBoolean()
  recreate?: boolean;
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

const OPERATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'in', 'notIn', 'startsWith', 'endsWith', 'contains', 'empty', 'notEmpty'] as const;

export class ConditionDto {
  @IsString()
  @IsNotEmpty({ message: 'Choose the column of the condition.' })
  @MaxLength(NAME_MAX)
  column!: string;

  @IsString()
  @MaxLength(1000)
  columnType!: string;

  @IsIn(OPERATORS)
  operator!: (typeof OPERATORS)[number];

  @IsString()
  @MaxLength(20_000)
  value!: string;

  @IsString()
  @MaxLength(4000)
  to!: string;
}

export class RuleValueDto {
  @IsIn(['value', 'column', 'null'])
  kind!: 'value' | 'column' | 'null';

  @IsString()
  @MaxLength(20_000)
  value!: string;

  @IsString()
  @MaxLength(1000)
  columnType!: string;
}

export class RuleCaseDto {
  @IsIn(['all', 'any'])
  match!: 'all' | 'any';

  @IsArray()
  @ArrayMinSize(1, { message: 'A rule needs a condition.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ConditionDto)
  conditions!: ConditionDto[];

  @ValidateNested()
  @Type(() => RuleValueDto)
  value!: RuleValueDto;
}

export class RuleDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'A rule needs a case.' })
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RuleCaseDto)
  cases!: RuleCaseDto[];

  @ValidateNested()
  @Type(() => RuleValueDto)
  otherwise!: RuleValueDto;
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

  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  fixed?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => RuleDto)
  rule?: RuleDto | null;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  sequence?: string | null;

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

  @IsOptional()
  @IsBoolean()
  match?: boolean;

  @IsOptional()
  @IsBoolean()
  onlyEmpty?: boolean;
}

export class UpdateDto {
  @IsString()
  @MaxLength(SQL_MAX)
  targetWhere!: string;

  @IsIn(['stop', 'skip', 'highest', 'lowest'])
  duplicates!: 'stop' | 'skip' | 'highest' | 'lowest';

  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(NAME_MAX)
  orderBy!: string | null;

  @IsString()
  @MaxLength(1000)
  orderType!: string;

  @IsBoolean()
  skipSame!: boolean;

  @IsBoolean()
  keepOld!: boolean;

  @IsInt()
  @Min(1000)
  @Max(1_000_000_000)
  rowsPerPart!: number;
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

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateDto)
  update?: UpdateDto | null;
}

export class PreviewUpdateDto extends StartMigrationDto {
  @IsBoolean()
  count!: boolean;
}

export class ExportMigrationsDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  runs!: string[];

  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  mappings!: string[];
}

export class ImportMigrationsDto {
  /** Checked by the service. */
  @IsObject()
  file!: Record<string, unknown>;
}

/** A table on its way from the source to the target. */
export class MappedTableDto {
  @ValidateNested()
  @Type(() => EndpointDto)
  source!: EndpointDto;

  @ValidateNested()
  @Type(() => EndpointDto)
  target!: EndpointDto;

  @ValidateNested()
  @Type(() => TableDto)
  table!: TableDto;

  @IsOptional()
  @IsBoolean()
  count?: boolean;
}

/** A table of the target. */
export class TableAtDto {
  @ValidateNested()
  @Type(() => EndpointDto)
  endpoint!: EndpointDto;

  @ValidateNested()
  @Type(() => TableDto)
  table!: TableDto;
}
