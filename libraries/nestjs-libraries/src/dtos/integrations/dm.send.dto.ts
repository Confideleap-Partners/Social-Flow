import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class DmSendDto {
  @IsString()
  @IsNotEmpty()
  recipientId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  message: string;
}
