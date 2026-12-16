import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../auth/auth.guard';
import { DiscordDmProfileService } from './discord-dm-profile.service';

@Controller('discord/profile')
@UseGuards(AuthGuard)
export class DiscordDmProfileController {
  constructor(private readonly profiles: DiscordDmProfileService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Req() req: AuthedRequest) {
    return this.profiles.get(owner(req));
  }

  @Patch('preferences')
  setPreferences(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.profiles.setPreferences(owner(req), body);
  }

  @Post('test')
  sendTest(@Req() req: AuthedRequest) {
    return this.profiles.sendTest(owner(req));
  }
}

function owner(req: AuthedRequest) {
  const user = req.session?.user;
  if (!user?.memberId || user.isAdmin || user.blocked) {
    throw new ForbiddenException('Требуется активный профиль');
  }
  return { memberId: user.memberId, userId: user.userId };
}
