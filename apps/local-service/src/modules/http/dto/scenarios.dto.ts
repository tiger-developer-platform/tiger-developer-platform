import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';

const NAME_MAX = 200;
/** Most step results a saved run keeps. */
const RESULTS_MAX = 5000;

export class SaveHttpScenarioDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(NAME_MAX)
  name!: string;

  @IsObject()
  definition!: Record<string, unknown>;
}

export class SaveHttpScenarioRunDto {
  @IsDateString()
  startedAt!: string;

  @IsInt()
  @Min(0)
  totalMs!: number;

  @IsInt()
  @Min(0)
  steps!: number;

  @IsInt()
  @Min(0)
  failedSteps!: number;

  @IsInt()
  @Min(0)
  checks!: number;

  @IsInt()
  @Min(0)
  failedChecks!: number;

  @IsBoolean()
  stopped!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(NAME_MAX)
  environmentName!: string | null;

  @IsArray()
  @ArrayMaxSize(RESULTS_MAX)
  @IsObject({ each: true })
  results!: Array<Record<string, unknown>>;
}
