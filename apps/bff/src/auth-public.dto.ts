import { ApiProperty } from '@nestjs/swagger';

export class PublicIdentity {
  @ApiProperty({ type: String, format: 'uuid' })
  usuario_id!: string;
}

export class PublicPersonalSpace extends PublicIdentity {
  @ApiProperty({ type: String, format: 'uuid' })
  espacio_id!: string;

  @ApiProperty({ type: String })
  nombre!: string;
}
