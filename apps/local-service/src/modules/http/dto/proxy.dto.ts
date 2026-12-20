import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveHttpProxyDto {
  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @MaxLength(2048)
  url!: string;

  @IsString()
  @MaxLength(512)
  username!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  password?: string;

  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  bypass!: string[];
}
