import type { McpToolPolicy, SaveMcpServerPayload } from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

class McpValueDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  value?: string;
}

export class SaveMcpServerDto implements SaveMcpServerPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsIn(['stdio', 'http'])
  transport!: SaveMcpServerPayload['transport'];

  @IsString()
  @MaxLength(2000)
  command!: string;

  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(4000, { each: true })
  args!: string[];

  @IsString()
  @MaxLength(2000)
  url!: string;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => McpValueDto)
  values!: McpValueDto[];

  @IsBoolean()
  enabled!: boolean;
}

export class SaveMcpPolicyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  tool!: string;

  @IsIn(['ask', 'allow', 'off'])
  policy!: McpToolPolicy;
}
