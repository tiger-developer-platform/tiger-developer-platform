import type {
  ConnectionEnvironment,
  CreateMessagingDestinationPayload,
  KafkaSettings,
  MessageToSend,
  MessagingData,
  MessagingFilter,
  MessagingHeader,
  MessagingSecrets,
  MessagingStart,
  MessagingSystem,
  ReadMessagesPayload,
  SaveMessagingConnectionPayload,
  SendMessagesPayload,
  TailMessagesPayload,
  TestMessagingConnectionPayload,
} from '@tiger-developer-platform/contracts';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

const MAX_NAME = 1000;
const MAX_PARTITION = 1_000_000;

export class SaveMessagingConnectionDto implements SaveMessagingConnectionPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsUUID()
  collectionId?: string | null;

  /** The drivers decide which there are. */
  @IsString()
  @MaxLength(50)
  system!: MessagingSystem;

  @ValidateIf((_, value) => value !== null)
  @IsIn(['development', 'test', 'staging', 'production'])
  environment!: ConnectionEnvironment | null;

  @IsBoolean()
  readOnly!: boolean;

  /** Checked by the system's driver. */
  @IsObject()
  settings!: KafkaSettings;

  @IsObject()
  secrets!: MessagingSecrets;
}

export class TestMessagingConnectionDto extends SaveMessagingConnectionDto implements TestMessagingConnectionPayload {
  @IsOptional()
  @IsUUID()
  id?: string;
}

class FilterDto implements MessagingFilter {
  @IsString()
  @MaxLength(1000)
  text!: string;

  @IsIn(['any', 'key', 'value', 'headers'])
  in!: MessagingFilter['in'];
}

export class TailMessagesDto implements TailMessagesPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  destination!: string;

  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_PARTITION)
  partition!: number | null;

  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => FilterDto)
  filter!: FilterDto | null;
}

class StartDto {
  @IsIn(['newest', 'oldest', 'time', 'offset'])
  from!: MessagingStart['from'];

  @ValidateIf((start: StartDto) => start.from === 'time')
  @IsISO8601({ strict: true })
  time!: string;

  @ValidateIf((start: StartDto) => start.from === 'offset')
  @Matches(/^\d{1,18}$/, { message: 'The offset is a whole number.' })
  offset!: string;
}

export class ReadMessagesDto extends TailMessagesDto implements ReadMessagesPayload {
  @IsObject()
  @ValidateNested()
  @Type(() => StartDto)
  start!: StartDto;

  @IsInt()
  @Min(1)
  @Max(1000)
  limit!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1_000_000)
  cursor?: string;
}

class DataDto implements MessagingData {
  @IsIn(['text', 'base64'])
  encoding!: MessagingData['encoding'];

  @IsString()
  data!: string;
}

class HeaderDto implements MessagingHeader {
  @IsString()
  @MaxLength(MAX_NAME)
  name!: string;

  @ValidateIf((_, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => DataDto)
  value!: DataDto | null;
}

class MessageDto implements MessageToSend {
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => DataDto)
  key!: DataDto | null;

  @ValidateIf((_, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => DataDto)
  value!: DataDto | null;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HeaderDto)
  headers!: HeaderDto[];

  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(MAX_PARTITION)
  partition!: number | null;
}

export class SendMessagesDto implements SendMessagesPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  destination!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => MessageDto)
  messages!: MessageDto[];
}

class PropertyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(10_000)
  value!: string;
}

export class CreateDestinationDto implements CreateMessagingDestinationPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  name!: string;

  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(MAX_PARTITION)
  partitions!: number | null;

  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  @Max(1000)
  replicas!: number | null;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PropertyDto)
  properties!: PropertyDto[];
}

export class DestinationQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  name!: string;
}

export class MessageQueryDto extends DestinationQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  message!: string;
}

export class GroupsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  destination?: string;
}
