import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class InstagramReplyDto {
  @IsString()
  @IsNotEmpty()
  commentId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  message: string;
}
