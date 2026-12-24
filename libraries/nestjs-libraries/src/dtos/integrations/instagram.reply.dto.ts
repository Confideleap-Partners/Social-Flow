import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class InstagramReplyDto {
  // Needed to DM on X, where the message goes to the person and not to the comment.
  @IsOptional()
  @IsString()
  commenterId?: string;

  @IsString()
  @IsNotEmpty()
  commentId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  message: string;
}
