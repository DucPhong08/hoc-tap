import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateUserDto {
  @IsEmail()
  @MaxLength(150)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(100)
  password!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  lastName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatar?: string;
}
