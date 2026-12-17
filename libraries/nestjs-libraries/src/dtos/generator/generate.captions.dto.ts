import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class CaptionMediaDto {
  @IsString()
  id: string;
}

class CaptionChannelDto {
  @IsString()
  id: string;

  @IsString()
  identifier: string;

  @IsOptional()
  @IsString()
  additionalSettings?: string;

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => CaptionMediaDto)
  media: CaptionMediaDto[];
}

export class GenerateCaptionsDto {
  @IsString()
  @MinLength(1)
  prompt: string;

  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CaptionChannelDto)
  channels: CaptionChannelDto[];
}
