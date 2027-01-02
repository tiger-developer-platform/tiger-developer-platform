import type { OpenTerminalPayload } from '@tiger-developer-platform/contracts';
import { IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class TerminalSizeDto {
  @IsInt()
  @Min(2)
  @Max(1000)
  cols!: number;

  @IsInt()
  @Min(1)
  @Max(1000)
  rows!: number;
}

export class OpenTerminalDto extends TerminalSizeDto implements OpenTerminalPayload {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  shell?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  folder?: string;
}

export class TerminalInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1_000_000)
  data!: string;
}

export class RenameTerminalDto {
  @IsString()
  @Matches(/\S/, { message: 'Enter a name.' })
  @MaxLength(100)
  name!: string;
}
