import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import type { ParseProgramRequest, ProgramCallRequest } from '@tiger-developer-platform/contracts';

/** An IBM i object name; the national letters of the system are allowed. They go into a command, so nothing else is. */
const NAME = '[\\p{L}$#@][\\p{L}\\p{N}$#@_.]{0,9}';
const OBJECT_NAME = new RegExp(`^${NAME}$`, 'u');
const LIBRARY = new RegExp(`^(${NAME}|\\*LIBL|\\*CURLIB)$`, 'u');

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const upperList = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((item: unknown) => upper({ value: item })) : value;

export class ParseProgramDto implements ParseProgramRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(5_000_000)
  pcml!: string;
}

export class ProgramCallDto extends ParseProgramDto implements ProgramCallRequest {
  @IsUUID()
  callId!: string;

  /** Name of the <program> in the PCML. */
  @IsString()
  @MaxLength(200)
  name!: string;

  @Transform(upper)
  @Matches(LIBRARY, { message: 'The library must be an IBM i name of up to 10 characters, *LIBL or *CURLIB.' })
  library!: string;

  @Transform(upper)
  @Matches(OBJECT_NAME, { message: 'The program must be an IBM i name of up to 10 characters.' })
  program!: string;

  @Transform(upperList)
  @IsArray()
  @ArrayMaxSize(250)
  @Matches(OBJECT_NAME, { each: true, message: 'Each name in the library list must be an IBM i name of up to 10 characters.' })
  libraries!: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65534)
  ccsid!: number | null;

  @IsInt()
  @Min(1)
  @Max(3600)
  timeoutSeconds!: number;

  /** Values by parameter name; structures are objects, arrays are lists. */
  @IsObject()
  values!: Record<string, unknown>;
}
