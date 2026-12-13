import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthedRequest } from '../auth/auth.guard';
import { TelegramProfileService } from './telegram-profile.service';

@Controller('telegram/profile')
@UseGuards(AuthGuard)
export class TelegramProfileController {
  constructor(private readonly profiles: TelegramProfileService) {}

  @Get()
  get(@Req() req: AuthedRequest) {
    return this.profiles.get(memberId(req));
  }

  @Post('link')
  @Header('Cache-Control', 'no-store')
  issueLink(@Req() req: AuthedRequest) {
    return this.profiles.issueLink(memberId(req));
  }

  @Post('confirm')
  @HttpCode(200)
  confirm(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.profiles.confirm(memberId(req), body);
  }

  @Post('unlink')
  @HttpCode(200)
  unlink(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.profiles.unlink(memberId(req), body);
  }

  @Patch('preferences')
  setPreferences(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.profiles.setPreferences(memberId(req), body);
  }

  @Post('test')
  sendTest(@Req() req: AuthedRequest) {
    return this.profiles.sendTest(memberId(req));
  }
}

@Controller('telegram/webhook')
export class TelegramWebhookController {
  constructor(private readonly profiles: TelegramProfileService) {}

  @Post()
  @HttpCode(200)
  receive(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() body: unknown,
  ) {
    return this.profiles.receive(secret, body);
  }
}

function memberId(req: AuthedRequest): string {
  const user = req.session?.user;
  if (!user?.memberId || user.isAdmin || user.blocked) {
    throw new ForbiddenException('Требуется активный профиль');
  }
  return user.memberId;
}
