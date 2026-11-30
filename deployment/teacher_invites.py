"""Compatibility entry point: teacher signup no longer needs invitations."""
from backend.app.config import load_settings


def main():
    print('Teacher invitations are no longer required.')
    print('Open signup, select Teacher, and upload a college ID photo:')
    print(load_settings().frontend_origin + '/register')


if __name__ == '__main__':
    main()
